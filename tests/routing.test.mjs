// Live-browser integration tests. Point SAMAJH_TEST_URL at a running Samajh
// instance and make Playwright available to Node. An existing Chromium binary
// can be selected with PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

const baseURL = process.env.SAMAJH_TEST_URL;
const hashes = { home: "", explore: "#explore", sarthi: "#app", docs: "#docs", profile: "#profile" };
const pageIds = { home: "home", explore: "panel-explore", sarthi: "sarthi-page", docs: "panel-work", profile: "panel-profile" };
const headings = { home: "#hero-title", explore: "#explore-title", sarthi: "#sarthi-title", docs: "#work-title", profile: "#profile-title" };
const screenshotDir = process.env.SAMAJH_SCREENSHOT_DIR;

describe("destination routing in Chromium", { skip: !baseURL && "Set SAMAJH_TEST_URL for live browser tests" }, () => {
  let browser, page, errors;

  before(async () => {
    const { chromium } = createRequire(import.meta.url)("playwright");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  });
  after(async () => { await browser?.close(); });
  beforeEach(async () => {
    page = await browser.newPage({ baseURL });
    errors = [];
    page.on("pageerror", error => errors.push(error.message));
  });
  afterEach(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });

  async function check(view, hash = hashes[view], tab = "dash") {
    // Same-document navigation can finish before hashchange has canonicalized
    // a legacy alias. Wait for the actual URL, then check the independent DOM.
    await page.waitForURL(url => url.pathname === "/" && url.hash === hash, { timeout: 5000 });
    await page.locator("#" + pageIds[view]).waitFor({ state: "visible", timeout: 5000 });
    // Check rendered boxes as well as attributes: a CSS display override,
    // misplaced workspace, or wrongly reactivated panel must fail this test.
    const boxes = await page.locator("#app-shell > [data-page]").evaluateAll(pages => pages.map(p => ({
      id: p.id, shown: p.getClientRects().length > 0, hidden: p.hidden, inert: p.inert,
      active: p.classList.contains("is-active"), display: getComputedStyle(p).display,
    })));
    assert.equal(boxes.length, 5);
    for (const p of boxes) {
      const selected = p.id === pageIds[view];
      assert.deepEqual([p.shown, p.active, p.hidden, p.inert], [selected, selected, !selected, !selected], p.id);
      assert.equal(p.display === "none", !selected, p.id);
    }
    assert.deepEqual(await page.locator("[data-primary][aria-current=page], [data-primary].is-active")
      .evaluateAll(buttons => buttons.map(b => [b.dataset.primary, b.getAttribute("aria-current"), b.classList.contains("is-active")])),
    [[view, "page", true]]);
    const content = {
      home: "#home-main", explore: "#explore-search", docs: "#work-view", profile: "#profile-title", sarthi: "#sarthi-workspace",
    };
    for (const [owner, selector] of Object.entries(content)) {
      assert.equal(await page.locator(selector).isVisible(), owner === view && (owner !== "sarthi" || tab === "dash"), selector);
    }
    assert.deepEqual(await page.locator("#sarthi-page > .panel:visible").evaluateAll(els => els.map(el => el.id)),
      view === "sarthi" ? ["panel-" + tab] : []);
    if (view !== "sarthi" || tab === "dash") {
      const heading = page.locator(headings[view]);
      assert.ok(await heading.isVisible());
      assert.notEqual((await heading.innerText()).trim(), "");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "horizontal overflow");
  }

  async function clickPage(view, screenshotWidth) {
    await page.locator(`[data-primary="${view}"]`).click();
    await check(view);
    await page.waitForFunction(() => window.scrollY === 0, null, { timeout: 5000 });
    if (screenshotDir && [390, 1440].includes(screenshotWidth)) {
      if (view === "explore") await page.locator(".explore-card").first().waitFor();
      await page.screenshot({ path: join(screenshotDir, `${screenshotWidth === 390 ? "mobile" : "desktop"}-${view}.png`), animations: "disabled" });
    }
    await page.waitForFunction(() => {
      const root = document.scrollingElement;
      root.scrollTo({ top: root.scrollHeight, behavior: "instant" });
      return root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
    }, null, { timeout: 5000 });
    await check(view);
  }

  for (const width of [320, 375, 390, 768, 1024, 1440]) {
    it(`renders one page through the five navigation links at ${width}px`, async () => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await check("home");
      const order = await page.locator("[data-primary]").evaluateAll(buttons =>
        buttons.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(b => b.dataset.primary));
      assert.deepEqual(order, ["home", "explore", "sarthi", "docs", "profile"]);
      const targets = await page.locator("[data-primary]").evaluateAll(items => items.map(item => {
        const rect = item.getBoundingClientRect();
        const label = item.querySelector(".primary-nav-label");
        return { x: rect.x, width: rect.width, height: rect.height, clipped: label.scrollWidth > label.clientWidth };
      }));
      for (const target of targets) {
        assert.ok(target.width >= 44 && target.height >= 44 && !target.clipped);
        assert.ok(target.x >= 0 && target.x + target.width <= width);
        assert.ok(Math.abs(target.width - targets[2].width) < 1);
      }
      if (width <= 800) {
        assert.equal(await page.locator("#primary-nav").evaluate(nav => getComputedStyle(nav).position), "fixed");
        assert.ok(Math.abs(targets[2].x + targets[2].width / 2 - width / 2) < 1);
      }
      await clickPage("explore", width);
      await clickPage("sarthi", width);
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      assert.ok(await page.locator("#sarthi-send").evaluate(button => {
        const nav = document.getElementById("primary-nav");
        const boundary = getComputedStyle(nav).position === "fixed" ? nav.getBoundingClientRect().top : innerHeight;
        return button.getBoundingClientRect().bottom <= boundary;
      }), "composer control is unobstructed");
      await page.locator("#sarthi-input").fill("Unsent draft");
      await page.waitForFunction(() => {
        const root = document.scrollingElement;
        root.scrollTo({ top: root.scrollHeight, behavior: "instant" });
        return root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
      }, null, { timeout: 5000 });
      await check("sarthi");
      await clickPage("docs", width);
      await page.locator('.dash-action[data-dash-tab="doc"]').click({ trial: true });
      await clickPage("profile", width);
      await page.locator("#profile-language").click({ trial: true });
      await clickPage("home", width);
      await page.goBack();
      await check("profile");
      await page.goBack();
      await check("docs");
      await page.goBack();
      await check("sarthi");
      assert.equal(await page.locator("#sarthi-input").inputValue(), "Unsent draft");
      await page.goBack();
      await check("explore");
      await page.goForward();
      await check("sarthi");
      await page.goForward();
      await check("docs");
      await page.goForward();
      await check("profile");
      await page.goForward();
      await check("home");
    });
  }

  it("resolves fresh loads, reloads, capability aliases and unknown hashes", async () => {
    for (const view of Object.keys(hashes)) {
      await page.goto("about:blank");
      await page.goto("/" + hashes[view]);
      await check(view);
      await page.reload();
      await check(view);
    }
    await page.goto("/#work");
    await check("docs");
    await page.reload();
    await check("docs");
    await page.goto("/#docs/documents");
    await check("docs", "#docs/documents");
    assert.ok(await page.locator("#work-documents").isVisible());
    for (const tab of ["doc", "forms", "track", "foryou", "autofill", "centres"]) {
      await page.goto("/#sarthi/" + tab);
      await check("sarthi", "#app-" + tab, tab);
    }
    await page.goto("/#no-such-route");
    await check("home");
  });

  it("restores different scroll positions for separate visits to the same route", async () => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto("/#explore");
    await page.locator(".explore-card").first().waitFor();
    await page.evaluate(() => scrollTo({ top: 450, behavior: "instant" }));
    await page.locator('[data-primary="profile"]').evaluate(link => link.focus({ preventScroll: true }));
    await page.keyboard.press("Enter");
    await check("profile");
    await page.goBack();
    await check("explore");
    assert.equal(await page.evaluate(() => scrollY), 450);
    await page.goForward();
    await check("profile");
    await page.locator('[data-primary="explore"]').click();
    await check("explore");
    assert.equal(await page.evaluate(() => scrollY), 0);
  });

  it("routes shared tab requests from My Docs and Profile, including a paperwork card click", async () => {
    await page.goto("/");
    for (const view of ["docs", "profile"]) {
      await clickPage(view);
      await page.evaluate(() => window.SAMAJH_SELECT_TAB("dash"));
      await check("sarthi");
      await page.goBack();
      await check(view);
    }
    await clickPage("docs");
    await page.locator('.dash-action[data-dash-tab="forms"]').click();
    await check("sarthi", "#app-forms", "forms");
    await page.goBack();
    await check("docs");
  });

  it("retains the preview conversation ID, messages and draft until New conversation", async () => {
    await page.goto("/?sarthi_demo=1#app");
    const input = page.locator("#sarthi-input");
    await input.fill("Routing test conversation");
    await page.locator("#sarthi-send").click();
    const current = page.locator("#sarthi-history-list [data-conv-id][aria-current=true]");
    await current.waitFor({ state: "attached" });
    const id = await current.getAttribute("data-conv-id");
    await input.fill("Continue this conversation");
    await clickPage("docs");
    assert.match(await page.locator("#work-sarthi-body").innerText(), /Routing test conversation/);
    await clickPage("profile");
    await clickPage("home");
    await clickPage("sarthi");
    assert.equal(new URL(page.url()).search, "?sarthi_demo=1");
    assert.equal(await current.getAttribute("data-conv-id"), id);
    assert.match(await page.locator("#sarthi-messages").innerText(), /Routing test conversation/);
    assert.equal(await input.inputValue(), "Continue this conversation");
    await page.locator("#sarthi-new").click();
    assert.equal(await input.inputValue(), "");
    assert.equal(await current.count(), 0);
    assert.equal(await page.locator("#sarthi-history-list [data-conv-id]").count(), 1);
  });

  it("searches the real directory and drafts a contextual question without sending", async () => {
    await page.goto("/#app");
    await page.locator("#sarthi-input").fill("Keep my earlier draft");
    await clickPage("explore");
    await page.locator('[data-category="education"]').waitFor();
    await page.locator('[data-category="centres"]').click();
    await page.locator("#explore-search").fill("Mumbai");
    assert.ok(await page.locator(".explore-card").filter({ hasText: "Mumbai" }).first().isVisible());
    await page.locator('[data-category="education"]').click();
    await page.locator("#explore-search").fill("scholarship");
    const card = page.locator(".explore-card").filter({ hasText: "National Scholarship Portal" });
    await card.waitFor();
    assert.ok(await card.getByText("Eligibility", { exact: true }).isVisible());
    assert.match(await card.locator('a[href^="https://scholarships.gov.in"]').getAttribute("href"), /scholarships\.gov\.in/);
    await card.locator("[data-explore-ask]").click();
    await check("sarthi");
    assert.match(await page.locator("#sarthi-input").inputValue(), /Keep my earlier draft\n\n.*National Scholarship Portal/);
    assert.equal(await page.locator(".sarthi-msg.is-user").count(), 0);
    assert.equal(await page.locator("#sarthi-engine-state").getAttribute("data-state"), "not-connected");
    await clickPage("docs");
    await page.locator('[data-docs-nav="scholarships"]').click();
    assert.strictEqual(await page.locator('[data-docs-nav="scholarships"]').getAttribute("aria-current"), "location");
    assert.ok(await page.locator("#docs-scholarships-body [data-dash-signin]").isVisible());
    assert.equal(await page.locator("#work-documents").isVisible(), false);
  });

  it("uses the mobile capability sheet with keyboard focus and keeps the composer clear", async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/#app");
    const history = page.locator("#sarthi-history-toggle");
    await history.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Conversations" });
    assert.ok(await drawer.isVisible());
    assert.ok(await drawer.locator("#sarthi-new").evaluate(button => button === document.activeElement));
    await page.keyboard.press("Shift+Tab");
    assert.ok(await drawer.getByRole("button", { name: "Close" }).evaluate(button => button === document.activeElement));
    await page.keyboard.press("Escape");
    assert.equal(await drawer.count(), 0);
    assert.ok(await history.evaluate(button => button === document.activeElement));
    const capability = page.locator("#sarthi-cap-btn");
    await capability.focus();
    assert.ok(await capability.evaluate(button => button.matches(":focus-visible")));
    await page.keyboard.press("Enter");
    assert.equal(await capability.getAttribute("aria-expanded"), "true");
    assert.equal(await page.getByRole("menuitemradio").count(), 6);
    assert.equal(await page.locator("#sarthi-cap-menu").evaluate(menu => getComputedStyle(menu).position), "fixed");
    await page.keyboard.press("Escape");
    assert.equal(await capability.getAttribute("aria-expanded"), "false");
    assert.ok(await capability.evaluate(button => button === document.activeElement));
    await page.locator("#sarthi-input").focus();
    await page.keyboard.type("An editable draft");
    assert.equal(await page.locator("#sarthi-input").inputValue(), "An editable draft");
    assert.equal(await page.locator(".sarthi-msg.is-user").count(), 0);
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, "height", { configurable: true, value: 450 });
      window.visualViewport.dispatchEvent(new Event("resize"));
    });
    assert.equal(await page.locator(".has-soft-keyboard").count(), 1);
    assert.ok(await page.locator("#sarthi-send").evaluate(button => button.getBoundingClientRect().bottom <= 450));
    await page.locator("#sarthi-input").blur();
    await page.waitForFunction(() => !document.body.classList.contains("has-soft-keyboard"));
  });

  it("renders ten languages without raw keys or clipped navigation at 320px", async () => {
    await page.setViewportSize({ width: 320, height: 820 });
    await page.goto("/#explore");
    await page.locator(".explore-card").first().waitFor();
    for (const language of ["en", "hi", "mr", "ta", "te", "bn", "gu", "kn", "ml", "pa"]) {
      await page.locator("#lang-select").selectOption(language);
      for (const view of Object.keys(hashes)) {
        await page.locator(`[data-primary="${view}"]`).click();
        await check(view);
        const visible = await page.locator("#primary-nav [data-i18n]:visible, [data-page].is-active [data-i18n]:visible").evaluateAll(elements =>
          elements.map(el => [el.dataset.i18n, el.textContent.trim(), window.SAMAJH_T(el.dataset.i18n)]));
        assert.ok(visible.length > 5, `${language} ${view}`);
        for (const [key, text, expected] of visible) {
          assert.ok(text && key !== text, `${language} ${view} ${key}`);
          assert.equal(text.replace(/\s+/g, " "), expected.trim().replace(/\s+/g, " "), `${language} ${view} ${key}`);
        }
        assert.equal(await page.locator(".primary-nav-label").evaluateAll(labels =>
          labels.some(label => label.scrollWidth > label.clientWidth || getComputedStyle(label).overflow === "hidden")), false);
      }
      await page.locator('[data-primary="sarthi"]').click();
      assert.doesNotMatch(await page.locator(".sarthi-empty-title").innerText(), /sarthi\.chat\.emptyTitle/);
    }
  });

  it("sets and persists comfort and language from the guest Profile at 320px", async () => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/#profile");
    assert.equal(await page.locator("#profile-export").isVisible(), false);
    await page.locator("#profile-language").selectOption("ml");
    await page.locator("#profile-comfort-contrast").check();
    await page.locator("#profile-comfort-spacing").check();
    await page.locator("#profile-comfort-size").focus();
    await page.keyboard.press("End");
    assert.equal(await page.locator("#profile-comfort-size-value").innerText(), "140%");
    await page.reload();
    await check("profile");
    assert.equal(await page.locator("#profile-language").inputValue(), "ml");
    assert.equal(await page.locator("#profile-comfort-size").inputValue(), "140");
    assert.ok(await page.locator("#profile-comfort-contrast").isChecked());
    for (const view of ["docs", "sarthi", "explore", "home"]) await clickPage(view);
  });

  it("runs the labelled preview through missing information, approval and rejection", async () => {
    const mutations = [];
    page.on("request", request => {
      if (request.method() !== "GET" && request.url().startsWith(baseURL)) mutations.push(request.url());
    });
    await page.goto("/?sarthi_demo=1#app");
    assert.match(await page.locator("#sarthi-engine-state").innerText(), /preview/i);
    const input = page.locator("#sarthi-input");
    const send = async text => {
      await input.fill(text);
      await page.locator("#sarthi-send").click();
    };
    await page.locator("#sarthi-file").setInputFiles({
      name: "unsupported.txt", mimeType: "text/plain", buffer: Buffer.from("Test fixture"),
    });
    assert.match(await page.locator("#sarthi-error").innerText(), /images and PDF/i);
    await send("Tell me about a scholarship");
    const form = page.locator("[data-missing-form]");
    await form.locator('button[type="submit"]').click();
    assert.equal(await form.locator(".has-error").count(), 2);
    await form.locator("select").selectOption("Maharashtra");
    await form.locator("input").fill("Example course");
    await form.locator('button[type="submit"]').click();
    await page.locator(".sarthi-card-title").getByText("Sample eligibility summary").waitFor();
    const activity = page.locator("#sarthi-activity-details");
    if (await activity.evaluate(el => el.open)) await activity.locator("summary").click();
    await activity.locator("summary").click();
    assert.ok(await activity.locator(".sarthi-activity-item").first().isVisible());

    const approve = page.locator('[data-approval-decision="approve"]');
    const reject = page.locator('[data-approval-decision="reject"]');
    for (const decision of ["approve", "reject"]) {
      await page.locator("#sarthi-new").click();
      await send("Check application progress");
      await approve.waitFor();
      if (decision === "approve") {
        await approve.click();
        assert.equal(await page.locator(".sarthi-approval-status.is-submitted").count(), 0);
        await page.locator("[data-approval-confirm]").check();
        await approve.click();
        assert.equal(await page.locator(".sarthi-approval-status.is-submitted").count(), 0);
        await page.locator('[data-draft-key$=":district"]').fill("Sample district");
        await approve.click();
        await page.getByText(/No application, form or request was sent to any government system/).waitFor();
      } else {
        await reject.click();
        await page.locator(".sarthi-approval-status.is-rejected").waitFor();
      }
      assert.equal(await approve.count() + await reject.count(), 0);
    }
    assert.deepEqual(mutations, []);
  });

  it("keeps editable voice drafts, cancels on navigation and reports permission denial (mocked recognition)", async () => {
    await page.addInitScript(() => {
      window.SpeechRecognition = class {
        start() {
          window.testRecognition = this;
          this.onstart();
        }
        abort() { this.aborted = true; }
      };
    });
    await page.goto("/#app");
    const mic = page.getByRole("button", { name: "Dictate a message with your voice", exact: true });
    const input = page.locator("#sarthi-input");
    await input.fill("Draft");
    await mic.click();
    assert.equal(await page.locator("#sarthi-mic").getAttribute("aria-pressed"), "true");
    await page.evaluate(() => {
      const result = [{ transcript: "spoken text" }];
      result.isFinal = true;
      window.testRecognition.onresult({ results: [result], resultIndex: 0 });
    });
    await clickPage("profile");
    assert.equal(await page.evaluate(() => window.testRecognition.aborted), true);
    await clickPage("sarthi");
    assert.equal(await input.inputValue(), "Draft spoken text");
    assert.equal(await page.locator(".sarthi-msg.is-user").count(), 0);
    await mic.click();
    await page.evaluate(() => window.testRecognition.onerror({ error: "not-allowed" }));
    assert.equal(await page.locator("#sarthi-mic").getAttribute("data-voice-state"), "permission-denied");
    assert.match(await page.locator("#sarthi-voice-status").innerText(), /microphone|permission/i);
  });

  it("uses real account, tracker and vault endpoints", { skip: !process.env.SAMAJH_TEST_WRITES }, async () => {
    await page.goto("/#profile");
    await page.locator("#profile-signin").click();
    await page.locator("#auth-tab-register").click();
    const email = `samajh-routing-${Date.now()}@example.net`;
    await page.locator("#reg-name").fill("Routing Verification");
    await page.locator("#reg-email").fill(email);
    await page.locator("#reg-password").fill("Browser-testing-only-238");
    await page.locator("#reg-consent").check();
    await page.locator("#register-form button[type=submit]").click();
    await page.locator("#profile-signed").waitFor();
    assert.equal(await page.locator("#profile-email").innerText(), email);

    await page.goto("/#app-track");
    await page.locator("#app-new-btn").click();
    await page.locator("#app-name").fill("National Scholarship Portal — verification");
    await page.locator("#app-form button[type=submit]").click();
    await page.locator(".app-card").filter({ hasText: "National Scholarship Portal — verification" }).waitFor();
    await page.reload();
    await page.locator(".app-card").filter({ hasText: "National Scholarship Portal — verification" }).waitFor();
    await page.locator('[data-primary="docs"]').click();
    await page.locator('[data-docs-nav="scholarships"]').click();
    await page.locator("#docs-scholarships-body").getByText("National Scholarship Portal — verification").waitFor();
    await page.locator("#docs-scholarships-body summary").click();
    assert.ok(await page.locator(".work-scholarship-list li").first().isVisible());
    await page.locator('[data-primary="explore"]').click();
    await page.locator("#explore-search").fill("National Scholarship Portal");
    const warnings = page.locator(".explore-card").getByText("Warnings", { exact: true });
    await warnings.click();
    assert.ok(await page.getByText(/NSP does not accept late applications/).isVisible());

    await page.locator('[data-primary="docs"]').click();
    await page.locator('[data-docs-nav="documents"]').click();
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 450;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 450, 450);
      ctx.fillStyle = "black";
      ctx.fillText("Disposable verification scan", 10, 30);
      return canvas.toDataURL().split(",")[1];
    });
    await page.locator("#docs-file").setInputFiles({
      name: "verification-scan.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
    });
    await page.locator("#docs-upload button").click();
    const doc = page.locator("#dash-docs-body .dash-doc-item").first();
    await doc.waitFor();
    await doc.locator("summary").click();
    const view = doc.locator("[data-scan-view]");
    const scanId = await view.getAttribute("data-scan-view");
    await view.click();
    await check("sarthi", "#app-doc", "doc");
    await page.locator("#paper-img").waitFor({ state: "visible" });

    await page.locator('[data-primary="profile"]').click();
    await page.locator("#profile-info-name").fill("Updated verification name");
    await page.locator("#profile-info-save").click();
    await page.locator("#profile-name").getByText("Updated verification name", { exact: true }).waitFor();
    const deleteDialog = page.waitForEvent("dialog").then(async dialog => {
      assert.equal(dialog.type(), "confirm");
      await dialog.dismiss();
    });
    await page.locator("#profile-delete").click();
    await deleteDialog;
    assert.ok(await page.locator("#profile-signed").isVisible());
    await page.locator("#profile-pw-current").fill("Unsaved test entry");
    await page.locator("#profile-signout").click();
    await page.locator("#profile-guest").waitFor();
    assert.equal(await page.locator("#profile-email").textContent(), "");
    assert.equal(await page.locator("#profile-pw-current").inputValue(), "");
    assert.equal(await page.locator("#app-list .app-card").count(), 0);
    const unauthorized = await page.request.get(`/api/scans/${scanId}/image`);
    assert.equal(unauthorized.status(), 401);
    await page.goto("/#docs/documents");
    assert.ok(await page.locator("#dash-docs-body [data-dash-signin]").isVisible());
    assert.equal(await page.locator("#docs-upload").isVisible(), false);
  });

  it("keeps About chapters usable with desktop pinning, mobile flow and reduced motion", async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/about.html");
    const track = page.locator("#about-track");
    assert.equal(await track.locator(".story-stage").evaluate(stage => getComputedStyle(stage).position), "sticky");
    await page.locator("[data-chapter-target='3']").click();
    await page.waitForFunction(() => document.querySelector("[data-chapter-target='3']").getAttribute("aria-current") === "step");
    assert.equal(await track.locator(".story-chapter[inert]").count(), 5);
    assert.ok(await track.locator(".story-rail-fill").evaluate(fill => getComputedStyle(fill).transform !== "none"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => !document.documentElement.classList.contains("about-enhanced"));
    assert.equal(await track.locator(".story-chapter[inert]").count(), 0);
    assert.equal(await track.locator(".story-chapter:visible").count(), 6);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(await track.locator(".story-chapter:visible").count(), 6);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
});
