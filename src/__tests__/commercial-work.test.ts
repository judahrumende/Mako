import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { runCommercialPilot } from "../commercial-pilot-cli.js";
import { commercialPilot } from "../commercial-pilot.js";
import { openPilotLedger } from "../commercial-pilot-storage.js";
import { compareSupplierExports } from "../skills/supplier-export.js";

const before = "sku,unit_price\nABC-1,10.00\nOLD-1,4.00";
const after = "sku,unit_price\nABC-1,12.50\nNEW-1,9.00";

it("checks the original supplier files again when the pilot CLI reopens a saved quote", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-upload-"));
  const oldHome = process.env.ARCHIPELAGO_HOME;
  process.env.ARCHIPELAGO_HOME = home;
  try {
    const quote = path.join(home, "quote.json");
    const old = path.join(home, "old.csv"), current = path.join(home, "new.csv");
    const unsupported = path.join(home, "new.txt");
    const terms = { id: "fixture", buyer: "Buyer", source: "Referral", mappingId: "sku",
      scope: "Compare", priceCents: 29900, maxCostCents: 1000, kind: "audit", rail: "bank" } as const;
    fs.writeFileSync(quote, JSON.stringify(terms));
    fs.writeFileSync(old, before);
    fs.writeFileSync(unsupported, after);
    expect(() => runCommercialPilot(["open", quote, old, unsupported])).toThrow(/New file.*csv/);
    fs.writeFileSync(current, after);
    const open = () => runCommercialPilot(["open", quote, old, current]);
    expect(open()).toMatchObject({ prepared: true, invoiceRef: null });
    expect(open()).toMatchObject({ prepared: true, invoiceRef: null });
    const ledger = openPilotLedger();
    try {
      const pilot = commercialPilot(ledger);
      pilot.record("fixture", { kind: "invoice", ref: "fixture-invoice" });
      pilot.record("fixture", { kind: "payment", ref: "fixture:payment", cents: 29900 });
      const prepared = runCommercialPilot(["prepare", "fixture"]);
      expect(prepared).not.toHaveProperty("sources");
      ledger.prepare("UPDATE pilot_orders SET result=json_remove(result,'$.sources') WHERE id='fixture'").run();
      expect(() => runCommercialPilot(["prepare", "fixture"])).toThrow(/source/i);
      open();
      expect(runCommercialPilot(["prepare", "fixture"])).toEqual(prepared);
      ledger.prepare("UPDATE pilot_orders SET result=json_set(result,'$.changes',json('[]')) WHERE id='fixture'").run();
      expect(() => runCommercialPilot(["prepare", "fixture"])).toThrow(/rows/i);
      expect(() => pilot.record("fixture", { kind: "delivery", ref: "fixture-delivery", fingerprint: prepared.fingerprint })).toThrow(/rows/i);
      expect(pilot.show("fixture").deliveryReceipt).toBeNull();
    } finally { ledger.close(); }
    fs.writeFileSync(current, after.replace("12.50", "12.5"));
    expect(open).toThrow(/different terms or inputs/);
    const legacy = { ...terms, id: "legacy" };
    const db = openPilotLedger();
    try {
      commercialPilot(db).open(legacy, compareSupplierExports(before, after));
    } finally {
      db.close();
    }
    fs.writeFileSync(quote, JSON.stringify(legacy));
    expect(open).toThrow(/review/i);
    fs.writeFileSync(current, after);
    expect(open).toThrow(/review/i);
    expect(runCommercialPilot(["show", legacy.id])).toMatchObject({ prepared: true, invoiceRef: null });
  } finally {
    if (oldHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = oldHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

async function chooseFiles(page: Page, newPrices = after) {
  await page.getByLabel("Old price file").setInputFiles({
    name: "old.csv", mimeType: "text/csv", buffer: Buffer.from(before),
  });
  await page.getByLabel("New price file").setInputFiles({
    name: "new.csv", mimeType: "text/csv", buffer: Buffer.from(newPrices),
  });
  await page.locator('[name="approvedFiles"]').check();
}

it("runs an offline sample and a manually paid audit with a linked repeat through Work", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "archipelago-commercial-work-"));
  const oldHome = process.env.ARCHIPELAGO_HOME;
  process.env.ARCHIPELAGO_HOME = home;
  const server = createDashboardServer();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port.");
    const origin = `http://127.0.0.1:${address.port}`;
    const api = (body: unknown) => fetch(`${origin}/api/work`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const unsupported = await api({ kind: "check-files", before, after, beforeName: "old.csv", afterName: "new.xls" });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ error: expect.stringMatching(/New file.*csv/) });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(5000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/work?view=sample`);
      await page.getByRole("button", { name: "Use these files" }).click();
      await page.getByRole("button", { name: "Compare prices" }).click();
      await page.getByRole("heading", { name: "What changed" }).waitFor();
      await page.getByRole("button", { name: "Price changes, 1" }).click();
      expect(await page.locator(".ws-price-visual").textContent()).toContain("Now $12.50");
      expect(await page.locator(".ws-price-visual").textContent()).not.toContain("RETIRED");
      await page.getByText("View all differences", { exact: true }).click();
      expect(await page.getByRole("row").filter({ hasText: "ABC-1" }).textContent()).toContain("$12.50");
      expect(fs.readdirSync(home, { recursive: true })).not.toContain("commercial-pilot.db");
      const unnamed = await api({ kind: "open", draftRevision: 0, approvedFiles: true, before, after,
        quote: { id: "unnamed", kind: "audit", buyer: "Buyer", source: "Referral", mappingId: "sku",
          scope: "Compare", rail: "bank", priceCents: 29900, maxCostCents: 1000 } });
      expect(unnamed.status).toBe(400);
      expect(await unnamed.json()).toMatchObject({ error: expect.stringMatching(/Old file.*name/) });
      expect((await (await fetch(`${origin}/api/work`)).json()).orders).toEqual([]);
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
      const launchStartedAt = (await launch.json()).startedAt;
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      expect((await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link").allTextContents()).map(item => item.trim()))
        .toEqual(["Home", "Live", "Chief of Staff", "Agents", "Finance", "Settings"]);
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
      await page.getByRole("button", { name: "Simulate successful payment" }).click();
      await page.getByRole("heading", { name: "Report delivered" }).waitFor();
      expect((await practice("pay")).ok).toBe(true);
      const report = await (await practice("report")).json();
      expect(report).toMatchObject({ sandbox: true, delivered: true });
      expect(report.report.changes).toHaveLength(3);
      const usdGoals = async () => (await fetch(`${origin}/api/usd-revenue-goals`)).json();
      expect((await usdGoals()).milestones[0].collectedCents).toBe(0);
      expect((await (await fetch(`${origin}/api/work`)).json()).orders).toEqual([]);
      await page.goto(`${origin}/work?view=sample`);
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
      await page.getByRole("heading", { name: "Work for Fixture Buyer" }).waitFor();
      const id = new URL(page.url()).searchParams.get("order");
      expect(id).toMatch(/^work-/);
      expect((await api({ kind: "prepare", id })).status).toBe(400);

      const submit = async (label: string) => {
        const control = page.getByRole("button", { name: label, exact: true });
        await control.locator("..").getByRole("checkbox").check();
        const [response] = await Promise.all([
          page.waitForResponse(reply => reply.url() === `${origin}/api/work` && reply.request().method() === "POST"),
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          control.click(),
        ]);
        expect(response.ok()).toBe(true);
      };
      await page.getByLabel("Invoice number or reference").fill("fixture-invoice");
      await submit("Record invoice reference");
      await page.getByLabel("Service amount received (USD)").fill("299.00");
      await page.getByLabel("Account and transaction reference").fill("fixture-account:transaction-one");
      const localTimestamp = () => page.evaluate(() => {
        const now = new Date();
        return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/:00$/, "");
      });
      await page.waitForFunction(startedAt => Math.floor(Date.now() / 1000) * 1000 >= startedAt, launchStartedAt);
      await page.getByLabel("Date and time received (local time)").fill(await localTimestamp());
      await submit("Confirm received payment");
      expect(await usdGoals()).toMatchObject({ startedAt: launchStartedAt, milestones: [
        expect.objectContaining({ collectedCents: 29900 }),
        expect.objectContaining({ collectedCents: 29900 }),
        expect.objectContaining({ collectedCents: 29900 }),
        expect.objectContaining({ collectedCents: 29900 }),
      ] });
      await page.getByRole("button", { name: "Open verified report" }).click();
      await page.getByRole("button", { name: "Download CSV" }).waitFor();
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download CSV" }).click();
      expect((await download).suggestedFilename()).toBe(`${id}-verified.csv`);
      const hold = { kind: "hold", ref: "fixture-account:hold-one" };
      const record = (entry: unknown) => api({ kind: "record", id, confirmed: true, entry });
      expect((await record(hold)).ok).toBe(true);
      await page.getByRole("button", { name: "Download CSV" }).click();
      await page.getByRole("alert").filter({ hasText: "Report release is paused" }).waitFor();
      expect((await record({ ...hold, kind: "resolve-hold" })).ok).toBe(true);
      expect((await record({ ...hold, ref: "fixture-account:hold-two" })).ok).toBe(true);
      expect((await api({ kind: "prepare", id })).status).toBe(400);
      expect((await record({ kind: "resolve-hold", ref: "fixture-account:hold-two" })).ok).toBe(true);

      await page.getByLabel("Sent message or submission reference").fill("fixture-delivery");
      await submit("Record delivery");
      await page.getByLabel("Buyer’s correction request reference").fill("fixture-correction-request");
      await submit("Record correction request");
      expect((await record({ kind: "acceptance", ref: "too-early", accepted: true })).status).toBe(400);
      await page.getByLabel("Buyer approval reference").fill("fixture-approved-correction");
      await chooseFiles(page, after.replace("12.50", "12.60"));
      await page.getByRole("button", { name: "Prepare correction" }).click();
      await page.getByRole("button", { name: "Open verified report" }).click();
      await page.getByLabel("Sent message or submission reference").fill("fixture-corrected-delivery");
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
      await page.getByRole("heading", { name: "Work for Fixture Buyer" }).waitFor();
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
      await page.getByRole("heading", { name: "Work for Fixture Buyer" }).waitFor();
      const replacement = new URL(page.url()).searchParams.get("order");
      expect(replacement).not.toBe(repeat);
      await page.goto(`${origin}/work?order=${repeat}`);
      await page.getByRole("link", { name: "Open replacement quote" }).waitFor();
      expect((await record({ kind: "reversal", ref: "fixture-account:reversal", cents: 1000 })).ok).toBe(true);
      expect((await record({ kind: "reversal", ref: "fixture-account:another-reversal", cents: 28900 })).ok).toBe(true);
      expect((await api({ kind: "prepare", id })).status).toBe(400);

      await page.getByRole("link", { name: "Back to work" }).click();
      await page.getByRole("link", { name: "Start a funded implementation" }).click();
      await page.getByLabel("Buyer name or reference").fill("Fixture Implementation");
      await page.getByLabel("Supplier or export mapping name").fill("net-suite-fixture");
      await page.getByRole("button", { name: "Review milestone" }).click();
      await page.getByRole("button", { name: "Save milestone" }).click();
      await page.getByRole("heading", { name: "Work for Fixture Implementation" }).waitFor();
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
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    if (oldHome === undefined) delete process.env.ARCHIPELAGO_HOME;
    else process.env.ARCHIPELAGO_HOME = oldHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 90_000);
