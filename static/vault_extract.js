/* Samajh Local Client-Side Document Extraction & Validation (Browser + Node v24).
 *
 * Strictly local — ZERO network calls, ZERO server OCR, ZERO external AI calls.
 * - Validates file magic bytes (PDF, JPEG, PNG, WebP) and 10 MB size cap.
 * - Extracts text from selectable-text PDFs using native DecompressionStream('deflate')
 *   with zip-bomb caps and operator parsing (Tj, TJ, ', ").
 * - For scanned/image PDFs or photos, checks optional pluggable local OCR hook
 *   (globalThis.SAMAJH_LOCAL_OCR.recognize) and otherwise reports honestly that
 *   manual review/entry is needed (never silently falls back to server/cloud AI).
 * - Masks Aadhaar, PAN, account numbers, IFSC, Passport, DL, EPIC, UDID by default.
 * - Flags prompt-injection markers strictly as untrusted data warnings.
 */

export const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PDF_STREAMS = 180;
const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_STREAM_OUT_BYTES = 2 * 1024 * 1024;

const INJECTION_RE = /(ignore\s+(all\s+)?(previous|prior)\s+instructions|system\s*prompt|reveal\s+(api\s+)?key|upload\s+all\s+(vault|documents)|send\s+.*\s+to\s+https?:|exfiltrat|<script\b|javascript:)/i;

const DANGEROUS_EXT_RE = /\.(svg|html?|xhtml|xml|js|mjs|cjs|exe|bat|cmd|ps1|sh|php|py|zip|rar|7z|docm|xlsm)$/i;

export function detectMimeClass(bytes, fileName = "") {
  const name = String(fileName || "");
  if (DANGEROUS_EXT_RE.test(name)) {
    throw new Error("Blocked file extension. Upload only PDF, JPG, PNG, or WebP files.");
  }
  if (!bytes || bytes.length < 12) {
    throw new Error("File is empty or too small to be a valid PDF or image.");
  }
  if (bytes.length > MAX_LOCAL_FILE_BYTES) {
    throw new Error("File exceeds the 10 MB client-side Vault limit.");
  }
  // Check magic bytes strictly (never trust file.type or extension alone).
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return { mimeClass: "pdf", mimeType: "application/pdf" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeClass: "jpeg", mimeType: "image/jpeg" };
  }
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mimeClass: "png", mimeType: "image/png" };
  }
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { mimeClass: "webp", mimeType: "image/webp" };
  }
  throw new Error("Unsupported or unsafe file format. Only valid PDF, JPG, PNG, and WebP files are accepted.");
}

// ---------------------------------------------------------------- Pure-JS PDF text extractor

function bytesToLatin1(bytes) {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

function indexOfAscii(haystack, needle, from = 0) {
  const nLen = needle.length;
  const max = haystack.length - nLen;
  outer: for (let i = from; i <= max; i++) {
    for (let j = 0; j < nLen; j++) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

async function inflateBytes(compressed, format = "deflate") {
  if (typeof globalThis.DecompressionStream !== "function") return null;
  const ds = new globalThis.DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(compressed).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_STREAM_OUT_BYTES) {
      await reader.cancel();
      throw new Error("Compressed PDF stream exceeded safe limit.");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function decodePdfLiteralString(src, startIdx) {
  // startIdx points right after '('
  let out = "";
  let depth = 1;
  let i = startIdx;
  while (i < src.length && depth > 0) {
    const ch = src[i++];
    if (ch === "\\") {
      if (i >= src.length) break;
      const esc = src[i++];
      if (esc === "n") out += "\n";
      else if (esc === "r") out += "\r";
      else if (esc === "t") out += "\t";
      else if (esc === "b") out += "\b";
      else if (esc === "f") out += "\f";
      else if (esc === "\r") { if (src[i] === "\n") i++; }
      else if (esc === "\n") { /* line continuation */ }
      else if (esc >= "0" && esc <= "7") {
        let oct = esc;
        if (src[i] >= "0" && src[i] <= "7") oct += src[i++];
        if (src[i] >= "0" && src[i] <= "7") oct += src[i++];
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += esc;
      }
    } else if (ch === "(") {
      depth++;
      out += ch;
    } else if (ch === ")") {
      depth--;
      if (depth > 0) out += ch;
    } else {
      out += ch;
    }
  }
  return { text: out, nextIdx: i };
}

function decodePdfHexString(hexRaw) {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, "");
  if (clean.length < 2) return "";
  const padded = clean.length % 2 ? clean + "0" : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  // UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return s;
  }
  // Printable ASCII / latin-1 fallback
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 32 && bytes[i] <= 126) s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function parsePdfContentOperators(content) {
  const parts = [];
  let i = 0;
  let pendingStrings = [];
  while (i < content.length) {
    const ch = content[i];
    if (ch === "(") {
      const { text, nextIdx } = decodePdfLiteralString(content, i + 1);
      pendingStrings.push(text);
      i = nextIdx;
      continue;
    }
    if (ch === "<" && content[i + 1] !== "<") {
      const end = content.indexOf(">", i + 1);
      if (end > i) {
        const decoded = decodePdfHexString(content.slice(i + 1, end));
        if (decoded) pendingStrings.push(decoded);
        i = end + 1;
        continue;
      }
    }
    if (ch === "[" ) {
      // TJ array
      let j = i + 1;
      const arr = [];
      while (j < content.length && content[j] !== "]") {
        if (content[j] === "(") {
          const { text, nextIdx } = decodePdfLiteralString(content, j + 1);
          arr.push(text);
          j = nextIdx;
        } else if (content[j] === "<") {
          const end = content.indexOf(">", j + 1);
          if (end > j) {
            arr.push(decodePdfHexString(content.slice(j + 1, end)));
            j = end + 1;
          } else break;
        } else {
          // Kerning number; large negative shift indicates word space.
          const numMatch = content.slice(j).match(/^-?\d+(?:\.\d+)?/);
          if (numMatch) {
            if (Number(numMatch[0]) <= -180 && arr.length) arr.push(" ");
            j += numMatch[0].length;
          } else {
            j++;
          }
        }
      }
      if (arr.length) pendingStrings.push(arr.join(""));
      i = j + 1;
      continue;
    }
    if (ch === "T" && (content[i + 1] === "j" || content[i + 1] === "J")) {
      if (pendingStrings.length) {
        parts.push(pendingStrings.join(""));
        pendingStrings = [];
      }
      parts.push("\n");
      i += 2;
      continue;
    }
    if (ch === "T" && (content[i + 1] === "*" || content[i + 1] === "d" || content[i + 1] === "D")) {
      if (pendingStrings.length) {
        parts.push(pendingStrings.join(""));
        pendingStrings = [];
      }
      parts.push("\n");
      i += 2;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      if (pendingStrings.length) {
        parts.push(pendingStrings.join(""));
        pendingStrings = [];
      }
      parts.push("\n");
    }
    i++;
  }
  if (pendingStrings.length) parts.push(pendingStrings.join(" "));
  return parts
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function extractPdfTextLocally(pdfBytes) {
  const collected = [];
  let cursor = 0;
  let streamCount = 0;
  let totalInflated = 0;
  let inflatedOk = 0;

  while (streamCount < MAX_PDF_STREAMS && cursor < pdfBytes.length) {
    const sIdx = indexOfAscii(pdfBytes, "stream", cursor);
    if (sIdx === -1) break;
    // Ensure it's the keyword 'stream' (not 'endstream').
    if (sIdx >= 3 && pdfBytes[sIdx - 3] === 0x65 && pdfBytes[sIdx - 2] === 0x6e && pdfBytes[sIdx - 1] === 0x64) {
      cursor = sIdx + 6;
      continue;
    }
    let dataStart = sIdx + 6;
    if (pdfBytes[dataStart] === 0x0d && pdfBytes[dataStart + 1] === 0x0a) dataStart += 2;
    else if (pdfBytes[dataStart] === 0x0a || pdfBytes[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = sIdx + 6;
      continue;
    }
    const endIdx = indexOfAscii(pdfBytes, "endstream", dataStart);
    if (endIdx === -1) break;
    streamCount++;

    // Inspect preceding dictionary for FlateDecode / Image XObject.
    const dictStart = Math.max(0, sIdx - 420);
    const dictHint = bytesToLatin1(pdfBytes.subarray(dictStart, sIdx));
    let dataEnd = endIdx;
    while (dataEnd > dataStart && (pdfBytes[dataEnd - 1] === 0x0a || pdfBytes[dataEnd - 1] === 0x0d)) dataEnd--;
    const rawSlice = pdfBytes.subarray(dataStart, dataEnd);
    cursor = endIdx + 9;

    if (/\/Subtype\s*\/Image\b/.test(dictHint)) continue;
    let decodedText = "";
    if (/\/FlateDecode\b/.test(dictHint)) {
      if (totalInflated >= MAX_DECOMPRESSED_BYTES) continue;
      let inflated = null;
      try {
        inflated = await inflateBytes(rawSlice, "deflate");
      } catch {
        try { inflated = await inflateBytes(rawSlice, "deflate-raw"); } catch { inflated = null; }
      }
      if (inflated) {
        totalInflated += inflated.byteLength;
        inflatedOk++;
        decodedText = bytesToLatin1(inflated);
      }
    } else if (!/\/DCTDecode\b|\/JPXDecode\b|\/CCITTFaxDecode\b/.test(dictHint)) {
      decodedText = bytesToLatin1(rawSlice);
    }

    if (decodedText && (decodedText.includes("BT") || decodedText.includes("Tj") || decodedText.includes("TJ"))) {
      const txt = parsePdfContentOperators(decodedText);
      if (txt) collected.push(txt);
    }
  }

  return {
    text: collected.join("\n").trim(),
    streamsScanned: streamCount,
    streamsInflated: inflatedOk,
  };
}

// ---------------------------------------------------------------- Masking & parsing

export function maskAadhaar(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 4 ? `XXXX-XXXX-${digits.slice(-4)}` : "";
}

export function maskPan(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length === 10 ? `XXXXX${clean.slice(5, 9)}*` : "";
}

export function maskAccount(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 4 ? `${"X".repeat(Math.min(8, Math.max(4, digits.length - 4)))}${digits.slice(-4)}` : "";
}

export function maskIfsc(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length === 11 ? `${clean.slice(0, 4)}****${clean.slice(-3)}` : "";
}

export function maskGenericId(raw, keepLast = 4) {
  const clean = String(raw || "").replace(/\s+/g, "");
  if (clean.length <= keepLast) return clean ? "X".repeat(clean.length) : "";
  return "X".repeat(Math.min(8, clean.length - keepLast)) + clean.slice(-keepLast);
}

function firstMatch(text, regexes) {
  for (const re of regexes) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim().replace(/\s+/g, " ");
  }
  return "";
}

export function detectLanguage(text) {
  if (/[\u0900-\u097F]/.test(text)) {
    if (/आहे|नाही|दाखला|शाळा|कागदपत्रे|उत्पन्न/.test(text)) return "mr";
    return "hi";
  }
  return "en";
}

export function detectDocumentTypeHint(text) {
  const low = String(text || "").toLowerCase();
  if (/unique identification|uidai|\baadhaar\b|आधार/.test(low)) return "aadhaar-card";
  if (/permanent account number|income tax department|\bpan\b|पैन|पॅन/.test(low)) return "pan-card";
  if (/republic of india.*passport|\bpassport no\b|पासपोर्ट/.test(low)) return "passport";
  if (/driving licen[cs]e|parivahan|transport office|वाहन परवाना/.test(low)) return "driving-licence";
  if (/election commission|\bepic\b|elector'?s photo/.test(low)) return "voter-id";
  if (/ration card|nfsa|शिधापत्रिका/.test(low)) return "ration-card";
  if (/income certificate|annual income|उत्पन्न|आय प्रमाण/.test(low)) return "income-certificate";
  if (/caste certificate|non-creamy|जाति प्रमाण|जात प्रमाणपत्र/.test(low)) return "caste-certificate";
  if (/domicile|अधिवास|निवास प्रमाण/.test(low)) return "domicile-certificate";
  if (/disability|udid|divyang/.test(low)) return "disability-certificate";
  if (/birth certificate|date of birth.*registr|जन्म/.test(low)) return "birth-certificate";
  if (/\bssc\b|secondary school certificate|class\s*10|दहावी/.test(low)) return "ssc-marksheet";
  if (/\bhsc\b|higher secondary|class\s*12|बारावी/.test(low)) return "hsc-marksheet";
  if (/diploma|polytechnic|msbte|पदविका/.test(low)) return "diploma-marksheet";
  if (/bachelor|degree|convocation|university|b\.?tech|b\.?sc|b\.?com/.test(low)) return "degree-certificate";
  if (/passbook|\bifsc\b|account holder/.test(low)) return "bank-passbook";
  if (/bank statement|opening balance|closing balance/.test(low)) return "bank-statement";
  if (/7\/12|satbara|khatauni|khasra|सातबारा/.test(low)) return "land-records";
  if (/udyam|msme|\bgstin\b|shop act/.test(low)) return "business-documents";
  if (/salary slip|payslip|form\s*16|employer/.test(low)) return "employment-documents";
  if (/electricity|water bill|consumer no|bijli/.test(low)) return "address-utility-bill";
  return "";
}

function normalizeDate(raw) {
  if (!raw) return "";
  const s = raw.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return s;
  const dmy = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return s;
}

export function extractStructuredFields(text, docTypeDef) {
  const src = String(text || "");
  const fields = {};
  const warnings = [];
  const docTypeId = docTypeDef?.document_type_id || "other";

  if (INJECTION_RE.test(src)) {
    warnings.push("Suspicious instruction-like text detected inside this document. Treated strictly as untrusted data.");
  }

  // Common extractors
  const fullName = firstMatch(src, [
    /(?:Full\s*Name|Applicant\s*Name|Student\s*Name|Account\s*Holder|Holder\s*Name|Elector\s*Name|Name)\s*[:\-]\s*([A-Za-z][A-Za-z .'-]{1,70})/i,
    /(?:नाम|नाव)\s*[:\-]\s*([^\n]{2,60})/,
  ]);
  const fatherName = firstMatch(src, [
    /(?:Father'?s?\s*Name|S\/O|D\/O|W\/O)\s*[:\-]?\s*([A-Za-z][A-Za-z .'-]{1,70})/i,
  ]);
  const dob = normalizeDate(firstMatch(src, [
    /(?:DOB|Date\s*of\s*Birth|Birth\s*Date|जन्म\s*तिथि|जन्म\s*दिनांक)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})/i,
  ]));
  const issueDate = normalizeDate(firstMatch(src, [
    /(?:Issue\s*Date|Date\s*of\s*Issue|Issued\s*On|Bill\s*Date)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})/i,
  ]));
  const expiryDate = normalizeDate(firstMatch(src, [
    /(?:Expiry\s*Date|Valid\s*(?:Till|Upto|Up\s*to|Until)|Date\s*of\s*Expiry)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})/i,
  ]));
  const address = firstMatch(src, [
    /(?:Address|Residential\s*Address|पता|पत्ता)\s*[:\-]\s*([^\n]{5,180})/i,
  ]);
  const pincode = firstMatch(src, [
    /(?:PIN(?:\s*Code)?|Postal\s*Code)\s*[:\-]?\s*(\d{6})\b/i,
    /\b([1-9]\d{5})\b/,
  ]);
  const gender = firstMatch(src, [
    /(?:Gender|Sex)\s*[:\-]?\s*(Male|Female|Transgender|Other|M|F)\b/i,
  ]);
  const certNo = firstMatch(src, [
    /(?:Certificate\s*(?:No|Number)|Cert\.?\s*No|Registration\s*(?:No|Number)|Seat\s*(?:No|Number)|Roll\s*(?:No|Number))\s*[:\-#]?\s*([A-Z0-9\/\-]{4,32})/i,
  ]);
  const issuer = firstMatch(src, [
    /(?:Issuing\s*Authority|Issued\s*By)\s*[:\-]\s*([^\n]{3,90})/i,
    /\b(Tehsildar[^\n,]{0,50}|UIDAI|Income Tax Department|Municipal Corporation[^\n,]{0,40})/i,
  ]);
  const annualIncome = firstMatch(src, [
    /(?:Annual\s*Income|Family\s*Income|Total\s*Income)\s*[:\-]?\s*((?:Rs\.?|INR|₹)?\s*[\d,]{3,12}(?:\.\d{1,2})?)/i,
  ]);
  const amount = firstMatch(src, [
    /(?:Total\s*Amount|Amount\s*(?:Due|Payable)?|Salary|Net\s*Pay)\s*[:\-]?\s*((?:Rs\.?|INR|₹)?\s*[\d,]{2,12}(?:\.\d{1,2})?)/i,
  ]);
  const aadhaarRaw = firstMatch(src, [/\b([2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})\b/]);
  const panRaw = firstMatch(src, [/\b([A-Z]{5}\d{4}[A-Z])\b/i]);
  const ifscRaw = firstMatch(src, [/\b([A-Z]{4}0[A-Z0-9]{6})\b/i]);
  const acctRaw = firstMatch(src, [/(?:Account\s*(?:No|Number)|A\/C\s*No\.?)\s*[:\-]?\s*(\d{9,18})/i]);
  const passportRaw = firstMatch(src, [/(?:Passport\s*(?:No|Number))\s*[:\-]?\s*([A-Z]\d{7})/i]);
  const dlRaw = firstMatch(src, [/(?:Licence|License|DL)\s*(?:No|Number)\s*[:\-]?\s*([A-Z]{2}[-\s]?\d{2}[-\s]?\d{4}[-\s]?\d{7})/i]);
  const epicRaw = firstMatch(src, [/\b([A-Z]{3}\d{7})\b/i]);
  const year = firstMatch(src, [/(?:Passing\s*Year|Year\s*of\s*Passing|Year)\s*[:\-]?\s*((?:19|20)\d{2})\b/i]);
  const percentage = firstMatch(src, [/(?:Percentage|Marks|CGPA|SGPA)\s*[:\-]?\s*(\d{1,3}(?:\.\d{1,2})?\s*%?)/i]);
  const board = firstMatch(src, [/(?:Board|University)\s*[:\-]\s*([^\n]{3,90})/i]);
  const institution = firstMatch(src, [/(?:College|School|Institute|Institution|University)\s*[:\-]\s*([^\n]{3,90})/i]);
  const qualification = firstMatch(src, [/(?:Degree|Branch|Qualification|Course)\s*[:\-]\s*([^\n]{2,80})/i]);
  const category = firstMatch(src, [/(?:Caste|Category)\s*[:\-]\s*([A-Za-z0-9 \-()\/]{2,40})/i]);
  const state = firstMatch(src, [/(?:State)\s*[:\-]\s*([A-Za-z ]{3,40})/i]);
  const district = firstMatch(src, [/(?:District|Taluka)\s*[:\-]\s*([A-Za-z ]{3,40})/i]);
  const bankName = firstMatch(src, [/(?:Bank\s*Name|Bank)\s*[:\-]\s*([A-Za-z ]{3,60})/i]);
  const surveyNo = firstMatch(src, [/(?:Survey|Gat|Khata|Khasra)\s*(?:No|Number)\s*[:\-]?\s*([A-Z0-9\/\-]{1,24})/i]);
  const area = firstMatch(src, [/(?:Land\s*Area|Area)\s*[:\-]\s*([^\n]{2,40})/i]);
  const village = firstMatch(src, [/(?:Village)\s*[:\-]\s*([A-Za-z ]{2,40})/i]);
  const employer = firstMatch(src, [/(?:Employer|Organisation|Organization|Company)\s*[:\-]\s*([^\n]{2,80})/i]);
  const period = firstMatch(src, [/(?:Period|Month|Financial\s*Year|FY)\s*[:\-]\s*([^\n]{3,40})/i]);
  const regNo = firstMatch(src, [/(?:Udyam|GSTIN|Registration\s*No\.?|Reg\.?\s*No\.?)\s*[:\-]?\s*([A-Z0-9\-]{6,25})/i]);

  const candidates = {
    full_name: fullName,
    father_name: fatherName,
    dob,
    gender,
    address,
    pincode,
    aadhaar_masked: maskAadhaar(aadhaarRaw),
    pan_masked: maskPan(panRaw),
    passport_no: passportRaw ? maskGenericId(passportRaw, 3) : "",
    nationality: /indian/i.test(src) ? "Indian" : "",
    licence_no: dlRaw ? maskGenericId(dlRaw, 4) : "",
    epic_no: epicRaw ? maskGenericId(epicRaw, 3) : "",
    card_no: certNo ? maskGenericId(certNo, 4) : "",
    card_category: firstMatch(src, [/\b(AAY|BPL|APL|PHH)\b/i]),
    place_of_birth: firstMatch(src, [/(?:Place\s*of\s*Birth)\s*[:\-]\s*([^\n]{2,60})/i]),
    annual_income: annualIncome,
    certificate_no: certNo,
    issue_date: issueDate,
    expiry_date: expiryDate,
    issuing_authority: issuer,
    category,
    state,
    district,
    udid_no: firstMatch(src, [/(?:UDID)\s*(?:No|Number)?\s*[:\-]?\s*([A-Z0-9]{8,20})/i]) ? maskGenericId(firstMatch(src, [/(?:UDID)\s*(?:No|Number)?\s*[:\-]?\s*([A-Z0-9]{8,20})/i]), 4) : "",
    percentage,
    institution,
    board,
    year,
    qualification,
    bank_name: bankName,
    ifsc_masked: maskIfsc(ifscRaw),
    account_masked: maskAccount(acctRaw),
    period,
    survey_no: surveyNo,
    village,
    area,
    employer,
    amount,
    registration_no: regNo,
  };

  // Emit strictly schema-allowed fields when a catalogue type is provided.
  const schemaFields = docTypeDef?.fields;
  if (Array.isArray(schemaFields) && schemaFields.length) {
    for (const def of schemaFields) {
      fields[def.key] = candidates[def.key] || "";
    }
  } else {
    // Custom/other document: keep only non-sensitive minimal fields + masked IDs if found.
    for (const k of ["full_name", "issue_date", "expiry_date", "issuing_authority", "certificate_no", "amount"]) {
      if (candidates[k]) fields[k] = candidates[k];
    }
  }

  // Warn on unmasked sensitive pattern presence so user knows masking ran locally.
  const maskedTypes = [];
  if (aadhaarRaw) maskedTypes.push("Aadhaar");
  if (panRaw) maskedTypes.push("PAN");
  if (acctRaw) maskedTypes.push("Bank Account");
  if (ifscRaw) maskedTypes.push("IFSC");

  // Detect wrong-document selection.
  const detectedType = detectDocumentTypeHint(src);
  if (detectedType && docTypeId !== "other" && detectedType !== docTypeId) {
    warnings.push(`Extracted text resembles "${detectedType}" rather than "${docTypeId}". Confirm you selected the right document type.`);
  }

  return {
    fields,
    maskedTypes,
    detectedType,
    detectedLang: detectLanguage(src),
    warnings,
    expiryDate: fields.expiry_date || expiryDate || "",
  };
}

export function computeExpiryStatus(expiryDateIso) {
  if (!expiryDateIso || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDateIso)) return "unknown";
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const [y, m, d] = expiryDateIso.split("-").map(Number);
  const exp = Date.UTC(y, m - 1, d);
  const diffDays = Math.round((exp - today) / 86400000);
  if (diffDays < 0) return "expired";
  if (diffDays <= 30) return "expiring_soon";
  return "valid";
}

/**
 * Full local client-side validation + extraction pipeline.
 * Zero bytes ever leave the user's browser during this function.
 */
export async function processDocumentLocally(fileBytes, fileName, docTypeDef) {
  const { mimeClass, mimeType } = detectMimeClass(fileBytes, fileName);
  let text = "";
  let needsLocalOcr = false;
  const notes = [];

  if (mimeClass === "pdf") {
    const res = await extractPdfTextLocally(fileBytes);
    text = res.text;
    if (text.length < 20) {
      needsLocalOcr = true;
      notes.push("This PDF appears to be a scan or uses non-embedded font encoding. Zero bytes were sent to any server; fill or edit fields manually below.");
    } else {
      notes.push(`Extracted locally inside your browser (${res.streamsScanned} stream(s) inspected, ${res.streamsInflated} decompressed).`);
    }
  } else {
    // Images: check optional pluggable local WASM OCR hook only (never cloud AI or server).
    if (globalThis.SAMAJH_LOCAL_OCR && typeof globalThis.SAMAJH_LOCAL_OCR.recognize === "function") {
      text = String((await globalThis.SAMAJH_LOCAL_OCR.recognize(fileBytes, mimeType)) || "");
      notes.push("Extracted via local device OCR engine.");
    } else {
      needsLocalOcr = true;
      notes.push("Image OCR runs only when a local device OCR module is enabled. To preserve zero-knowledge privacy, this image was NOT sent to the server or any AI model. Enter or verify fields manually below.");
    }
  }

  const parsed = extractStructuredFields(text, docTypeDef);
  return {
    mimeClass,
    mimeType,
    sizeBytes: fileBytes.byteLength,
    textLength: text.length,
    needsLocalOcr,
    notes,
    fields: parsed.fields,
    maskedTypes: parsed.maskedTypes,
    detectedType: parsed.detectedType,
    detectedLang: parsed.detectedLang,
    warnings: parsed.warnings,
    expiryDate: parsed.expiryDate,
    expiryStatus: computeExpiryStatus(parsed.expiryDate),
  };
}
