// Copies public static Samajh web assets into mobile/www for Capacitor bundling.
// Never copies databases, secrets, Python files, or private keys.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../../static");
const dst = path.resolve(here, "../www");

fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
fs.cpSync(src, dst, { recursive: true });
console.log("Synced static/ -> mobile/www");
