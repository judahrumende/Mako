import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";

const before = "sku,unit_price\nABC-1,10.00\nOLD-1,4.00";
const after = "sku,unit_price\nABC-1,12.50\nNEW-1,9.00";

async function chooseFiles(page: Page, newPrices = after) {
  await page.getByLabel("Old price file").setInputFiles({
    name: "old.csv", mimeType: "text/csv", buffer: Buffer.from(before),
  });
  await page.getByLabel("New price file").setInputFiles({
    name: "new.csv", mimeType: "text/csv", buffer: Buffer.from(newPrices),
  });
  await page.locator('[name="approvedFiles"]').check();
}

describe.sequential("commercial work through Jobs", () => {
  let home = "";
  let oldHome: string | undefined;
  let server: ReturnType<typeof createDashboardServer> | undefined;
  let browser: Browser | undefined;
  let page: Page;
  let origin = "";
  let launchStartedAt = 0;
  let auditId = "";

  const api = (body: unknown) => fetch(`${origin}/api/work`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  async function submit(label: string) {
    const control = page.getByRole("button", { name: label, exact: true });
    await control.locator("..").getByRole("checkbox").check();
    const response = page.waitForResponse(reply => reply.url() === `${origin}/api/work` && reply.request().method() === "POST");
    await control.click();
    expect((await response).ok()).toBe(true);
    await page.waitForLoadState();
  }

  async function localTimestamp() {
    return page.evaluate(() => {
      const now = new Date();
      return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/:00$/, "");
    });
  }

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-commercial-work-"));
    oldHome = process.env.ARCHIPELAGO_HOME;
    process.env.ARCHIPELAGO_HOME = home;
    server = createDashboardServer();
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port.");
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  }, 15_000);

  afterAll(async () => {
    if (browser) await browser.close();
    if (server) {
      await new Promise<void>(resolve => {
        server!.close(() => resolve());
        server!.closeAllConnections();
      });
    }
    if (oldHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = oldHome;
    if (home) fs.rmSync(home, { recursive: true, force: true });
  });

  it("keeps the offline sample, revenue goals, and canonical Live route separate", async () => {
    await page.goto(`${origin}/jobs/practice`);
    await page.getByRole("button", { name: "Use these files" }).click();
    await page.getByRole("button", { name: "Compare prices" }).click();
    await page.getByRole("heading", { name: "What changed" }).waitFor();
    await page.getByRole("button", { name: "Price changes, 1" }).click();
    expect(await page.locator(".ws-price-visual").textContent()).toContain("Now $12.50");
    expect(await page.locator(".ws-price-visual").textContent()).not.toContain("RETIRED");
    await page.getByText("View all differences", { exact: true }).click();
    expect(await page.getByRole("row").filter({ hasText: "ABC-1" }).textContent()).toContain("$12.50");
    expect(fs.readdirSync(home, { recursive: true })).not.toContain("commercial-pilot.db");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto(`${origin}/#revenue-goals`);
    const milestones = page.locator("#revenue-milestones button");
    await milestones.nth(1).click();
    expect(await page.locator("#goal-detail").textContent()).toMatch(/AUD\s10,000\.00/);
    await milestones.nth(1).press("ArrowLeft");
    expect(await page.locator("#goal-detail").textContent()).toMatch(/AUD\s1,000\.00/);
    expect(await page.getByText(/USD goals/).count()).toBe(0);
    const launch = await fetch(`${origin}/api/usd-revenue-goals`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmStart: true }),
    });
    expect(launch.ok).toBe(true);
    launchStartedAt = (await launch.json()).startedAt;
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    expect((await navigation.getByRole("link").allTextContents()).map(item => item.trim()))
      .toEqual(["Home", "Chief chat", "Agents", "Live", "Finance"]);
    expect(await navigation.getByRole("link", { name: "Live", exact: true }).getAttribute("href")).toBe("/live");
    expect(await page.locator(".ws-profile-card a").getAttribute("href")).toBe("/settings");
  }, 25_000);

  it("keeps sandbox checkout isolated and confirms a manually paid audit", async () => {
    await page.goto(`${origin}/work`);
    await page.goto(`${origin}/sandbox-checkout`);
    const opened = page.waitForResponse(reply => reply.url() === `${origin}/api/sandbox-checkout`);
    await page.getByRole("button", { name: "Use example files" }).click();
    const { id: practiceId } = await (await opened).json();
    const practice = (action: string) => fetch(`${origin}/api/sandbox-checkout`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ action, id: practiceId }),
    });
    expect((await practice("report")).status).toBe(400);
    await page.getByRole("button", { name: "Tap or drag card to review" }).click();
    await page.getByRole("button", { name: "Simulate successful payment" }).click();
    await page.getByRole("heading", { name: "Report delivered" }).waitFor();
    expect((await practice("pay")).ok).toBe(true);
    const report = await (await practice("report")).json();
    expect(report).toMatchObject({ sandbox: true, delivered: true });
    expect(report.report.changes).toHaveLength(3);
    const usdGoals = async () => (await fetch(`${origin}/api/usd-revenue-goals`)).json();
    expect((await usdGoals()).milestones[0].collectedCents).toBe(0);
    expect((await (await fetch(`${origin}/api/work`)).json()).orders).toEqual([]);

    await page.goto(`${origin}/jobs/practice`);
    await page.getByRole("button", { name: "Use these files" }).click();
    await page.getByRole("button", { name: "Compare prices" }).click();
    await page.getByRole("link", { name: "Start a real audit" }).click();
    await page.getByLabel("Buyer name or reference").fill("Fixture Buyer");
    await page.getByLabel("Supplier or export mapping name").fill("alpha-usd-unit");
    await page.getByRole("button", { name: "Save and finish later" }).click();
    await page.getByRole("link", { name: "Continue draft for Fixture Buyer" }).click();
    expect(await page.getByLabel("Supplier or export mapping name").inputValue()).toBe("alpha-usd-unit");
    await chooseFiles(page);
    await page.getByRole("button", { name: "Review quote" }).click();
    await page.getByRole("button", { name: "Save quote" }).click();
    await page.getByRole("heading", { name: "Order for Fixture Buyer" }).waitFor();
    const id = new URL(page.url()).searchParams.get("order");
    expect(id).toMatch(/^work-/);
    auditId = id!;
    expect((await api({ kind: "prepare", id })).status).toBe(400);

    await page.getByLabel("Invoice number or reference").fill("fixture-invoice");
    await submit("Record invoice reference");
    await page.getByLabel("Service amount received (USD)").fill("299.00");
    await page.getByLabel("Account and transaction reference").fill("fixture-account:transaction-one");
    await page.waitForFunction(startedAt => Math.floor(Date.now() / 1000) * 1000 >= startedAt, launchStartedAt);
    await page.getByLabel("Date and time received (local time)").fill(await localTimestamp());
    await submit("Confirm received payment");
    expect(await (await fetch(`${origin}/api/usd-revenue-goals`)).json()).toMatchObject({ startedAt: launchStartedAt, milestones: [
      expect.objectContaining({ collectedCents: 29900 }),
      expect.objectContaining({ collectedCents: 29900 }),
      expect.objectContaining({ collectedCents: 29900 }),
      expect.objectContaining({ collectedCents: 29900 }),
    ] });
  }, 25_000);

  it("exports and holds an audit report until all payment issues are resolved", async () => {
    const id = auditId;
    const record = (entry: unknown) => api({ kind: "record", id, confirmed: true, entry });
    await page.getByRole("button", { name: "Open verified report" }).click();
    await page.getByRole("button", { name: "Download CSV" }).waitFor();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download CSV" }).click();
    expect((await download).suggestedFilename()).toBe(`${id}-verified.csv`);
    const hold = { kind: "hold", ref: "fixture-account:hold-one" };
    expect((await record(hold)).ok).toBe(true);
    await page.getByRole("button", { name: "Download CSV" }).click();
    await page.getByRole("alert").filter({ hasText: "Report release is paused" }).waitFor();
    expect((await record({ ...hold, kind: "resolve-hold" })).ok).toBe(true);
    expect((await record({ ...hold, ref: "fixture-account:hold-two" })).ok).toBe(true);
    expect((await api({ kind: "prepare", id })).status).toBe(400);
    expect((await record({ kind: "resolve-hold", ref: "fixture-account:hold-two" })).ok).toBe(true);
  }, 25_000);

  it("corrects the audit, creates and replaces a repeat quote, and records reversals", async () => {
    const id = auditId;
    const record = (entry: unknown) => api({ kind: "record", id, confirmed: true, entry });
    await page.getByLabel("Sent message or submission reference").fill("fixture-delivery");
    await submit("Record delivery");
    await page.getByLabel("Buyer’s correction request reference").fill("fixture-correction-request");
    await submit("Record correction request");
    expect((await record({ kind: "acceptance", ref: "too-early", accepted: true })).status).toBe(400);
    await page.getByLabel("Buyer approval reference").fill("fixture-approved-correction");
    await chooseFiles(page, after.replace("12.50", "12.60"));
    const reviseResponse = page.waitForResponse(response => {
      if (response.request().method() !== "POST" || !response.url().endsWith("/api/work")) return false;
      try {
        const body = response.request().postDataJSON() as { kind?: string; id?: string };
        return body.kind === "revise" && body.id === id;
      } catch {
        return false;
      }
    });
    const correctionNavigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Prepare correction" }).click();
    expect((await reviseResponse).ok()).toBe(true);
    await correctionNavigation;
    expect(new URL(page.url()).searchParams.get("order")).toBe(id);
    const correctedDelivery = page.getByLabel("Sent message or submission reference");
    let releasePrepare!: () => void;
    let resolvePrepareStarted!: () => void;
    const prepareGate = new Promise<void>(resolve => { releasePrepare = resolve; });
    const prepareStarted = new Promise<void>(resolve => { resolvePrepareStarted = resolve; });
    const gatePrepare = async (route: Route) => {
      const request = route.request();
      const body = request.method() === "POST" ? request.postDataJSON() as { kind?: string } : undefined;
      if (body?.kind === "prepare") {
        resolvePrepareStarted();
        await prepareGate;
      }
      await route.continue();
    };
    await page.route("**/api/work", gatePrepare);
    try {
      await page.getByRole("button", { name: "Open verified report" }).click();
      await prepareStarted;
      expect(await correctedDelivery.count()).toBe(0);
      releasePrepare();
      await correctedDelivery.waitFor();
    } finally {
      releasePrepare();
      await page.unroute("**/api/work", gatePrepare);
    }
    await correctedDelivery.fill("fixture-corrected-delivery");
    await submit("Record corrected delivery");
    await page.getByLabel("Buyer response reference", { exact: true }).fill("fixture-accepted");
    await submit("Record final buyer response");
    await page.getByLabel("Follow-up reference").fill("fixture-follow-up");
    await page.getByLabel("What did the buyer do or ask for?").fill("Requested another export comparison.");
    await submit("Record follow-up");
    await page.getByRole("link", { name: "Create repeat quote" }).click();
    expect(await page.getByLabel("Buyer name or reference").inputValue()).toBe("Fixture Buyer");
    expect(await page.getByLabel("Quote amount (USD)").inputValue()).toBe("199.00");
    await chooseFiles(page, after.replace("12.50", "13.00"));
    await page.getByRole("button", { name: "Review quote" }).click();
    await page.getByRole("button", { name: "Save quote" }).click();
    await page.getByRole("heading", { name: "Order for Fixture Buyer" }).waitFor();
    const repeat = new URL(page.url()).searchParams.get("order");
    expect(repeat).not.toBe(id);
    expect((await api({ kind: "prepare", id: repeat })).status).toBe(400);
    await page.getByText("Void and replace quote", { exact: true }).click();
    await page.getByLabel("Voided invoice or quote reference").fill("fixture-void");
    await submit("Void unpaid quote");
    await page.getByRole("link", { name: "Review replacement" }).click();
    await chooseFiles(page, after.replace("12.50", "13.50"));
    await page.getByRole("button", { name: "Review quote" }).click();
    await page.getByRole("button", { name: "Save quote" }).click();
    await page.getByRole("heading", { name: "Order for Fixture Buyer" }).waitFor();
    const replacement = new URL(page.url()).searchParams.get("order");
    expect(replacement).not.toBe(repeat);
    await page.goto(`${origin}/jobs/order?order=${repeat}`);
    await page.getByRole("link", { name: "Open replacement quote" }).waitFor();
    expect((await record({ kind: "reversal", ref: "fixture-account:reversal", cents: 1000 })).ok).toBe(true);
    expect((await record({ kind: "reversal", ref: "fixture-account:another-reversal", cents: 28900 })).ok).toBe(true);
    expect((await api({ kind: "prepare", id })).status).toBe(400);
  }, 25_000);

  it("records and reviews a funded implementation milestone", async () => {
    await page.getByRole("link", { name: "Back to orders" }).click();
    await page.getByRole("link", { name: "Funded implementation" }).click();
    await page.getByLabel("Buyer name or reference").fill("Fixture Implementation");
    await page.getByLabel("Supplier or export mapping name").fill("net-suite-fixture");
    await page.getByRole("button", { name: "Review milestone" }).click();
    await page.getByRole("button", { name: "Save milestone" }).click();
    await page.getByRole("heading", { name: "Order for Fixture Implementation" }).waitFor();
    const milestone = new URL(page.url()).searchParams.get("order");
    expect((await api({ kind: "prepare", id: milestone, before, after, approvedFiles: true })).status).toBe(400);
    await page.getByLabel("Workroom and milestone reference").fill("fixture-workroom:milestone");
    await submit("Record funded milestone");
    await chooseFiles(page);
    await page.getByRole("button", { name: "Prepare handoff" }).click();
    await page.getByRole("button", { name: "Open verified report" }).click();
    await page.getByLabel("Sent message or submission reference").fill("fixture-workroom-submission");
    await submit("Record delivery");
    await page.getByLabel("Account and transaction reference").fill("fixture-workroom:release");
    await page.getByLabel("Service amount received (USD)").fill("750.00");
    await page.getByLabel("Date and time received (local time)").fill(await localTimestamp());
    await submit("Confirm released payment");
    await page.getByText(/Net cash USD\s750\.00/).waitFor();

    await page.goto(`${origin}/workspace?theme=light`);
    const recent = page.locator(".recent-orders");
    const newest = recent.locator("tbody tr").first();
    await newest.waitFor({ timeout: 4000 });
    expect(await newest.innerText()).toContain("Fixture Implementation");
    expect(await newest.locator("td").nth(2).innerText()).toBe("1");
    expect(await newest.locator("a").getAttribute("href")).toBe("/jobs/order?order=" + milestone);
    await recent.getByRole("button", { name: "Amount" }).click();
    expect(await recent.locator("th[aria-sort]").getAttribute("aria-sort")).toBe("ascending");
    await recent.locator("a[href$='" + milestone + "']").click();
    await page.getByRole("heading", { name: "Order for Fixture Implementation" }).waitFor();
    expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
  }, 25_000);
});
