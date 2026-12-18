import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { work } from "../agent/worker.js";
import { JobStore } from "../state/jobs.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { recordFixtureOwnerPayout as recordOwnerPayout } from "./fixtures/owner-payout.js";
import { growthAccounting } from "../growth-accounting.js";
import { growthCostFingerprint } from "../growth-cost-sources.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, draftSalesMail, finishSalesMail, qualifySalesLead, salesLead } from "../sales.js";
import { salesService } from "../dashboard/sales-service.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let origin: string;

async function start() {
  server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected local listener");
  origin = `http://127.0.0.1:${address.port}`;
}

async function stop() {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mandate-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  await start();
});

afterEach(async () => {
  await stop();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const read = () => fetch(`${origin}/api/operating-mandate`);

it("lets the Owner review, cancel and confirm in Settings, then blocks stale edits", async () => {
  const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 600 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/settings`);
    const panel = page.locator("#mandate");
    const edit = panel.getByRole("button", { name: "Edit mandate" });
    const review = panel.getByRole("button", { name: "Review terms" });
    const confirm = panel.getByRole("button", { name: "Confirm mandate" });
    await edit.press("Enter");
    for (const theme of ["Light", "Dark"]) {
      await page.getByLabel(theme, { exact: true }).check();
      for (const width of [1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 600 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
    }
    await panel.getByLabel("Protected reserve (AUD)").selectOption({ label: "0.00" });
    await panel.getByLabel("Research public opportunities").check();
    await review.click();
    expect(await panel.innerText()).toContain("Protected reserve (AUD): 0.00");
    await panel.getByRole("button", { name: "Cancel" }).click();
    expect((await (await read()).json()).current).toBeNull();
    await edit.click();
    await panel.getByLabel("Research public opportunities").check();
    await review.click();
    await confirm.press("Enter");
    await panel.getByText(/Effective revision 1/).waitFor();
    await page.reload();
    await panel.getByText(/Effective revision 1/).waitFor();
    expect(await panel.innerText()).toContain("Research public opportunities: Yes");
    await edit.click();
    await review.click();
    expect((await post({ ...first, expectedRevision: 1 })).status).toBe(200);
    await confirm.click();
    await panel.getByText(/mandate changed/).waitFor();
    await panel.getByRole("button", { name: "Reload mandate" }).press("Enter");
    await panel.getByText(/Effective revision 2/).waitFor();
    expect(await edit.evaluate(button => button === document.activeElement)).toBe(true);
    await edit.click();
    expect(await panel.getByLabel("Protected reserve (AUD)").inputValue()).toBe("0.00");
    await panel.getByRole("button", { name: "Cancel" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.route("**/api/operating-mandate", route => route.abort());
    await page.reload();
    await panel.getByText(/Could not verify the mandate/).waitFor();
    expect(await edit.count()).toBe(0);
    await page.unroute("**/api/operating-mandate");
    await page.route("**/api/operating-mandate", async route => {
      await page.getByLabel("Dark", { exact: true }).focus();
      await route.continue();
    });
    await panel.getByRole("button", { name: "Reload mandate" }).press("Enter");
    await edit.waitFor();
    expect(await page.getByLabel("Dark", { exact: true }).evaluate(input => input === document.activeElement)).toBe(true);
  } finally {
    await browser.close();
  }
});

it("retains the confirmed ceiling when restoring a fleet backup", async () => {
  expect((await post(first)).status).toBe(200);
  const before = await (await read()).json();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mandate-backup-"));
  try {
    const backup = path.join(root, "backup");
    const restored = path.join(root, "restored");
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", home, backup]);
    execFileSync(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    expect((await (await read()).json()).current).toEqual(before.current);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const post = (input: unknown, source = origin) => fetch(`${origin}/api/operating-mandate`, {
  method: "POST", headers: { Origin: source, "Content-Type": "application/json" }, body: JSON.stringify(input),
});

const first = {
  confirm: true, expectedRevision: 0, policyVersion: 3,
  terms: {
    research: true, supplierAudits: false, manageTeams: false, customerReplies: false,
    openAi: true, tavily: false, agentMail: false, inboundOnly: true,
    monthlyAudCents: 1000, monthlyUsdCents: 0, reserveAudCents: 0, growthPercent: 0,
  },
};

function installLegacyDecision({ version = 1, terms = JSON.stringify(first.terms), time = 1700000000000 } = {}) {
  const db = new Database(path.join(home, "operating-mandate.db"));
  try {
    db.exec(`CREATE TABLE decisions (
      revision INTEGER PRIMARY KEY, confirmedAt INTEGER NOT NULL, policyVersion INTEGER NOT NULL, terms TEXT NOT NULL
    )`);
    db.prepare("INSERT INTO decisions VALUES (1, ?, ?, ?)").run(time, version, terms);
  } finally {
    db.close();
  }
}

it("replaces only undispatched legacy offers and requires approval of the new quote", async () => {
  const terms = { ...first.terms, supplierAudits: true, customerReplies: true, inboundOnly: false };
  expect((await post({ ...first, terms })).status).toBe(200);
  for (const sent of [false, true]) {
    const name = sent ? "uncertain" : "unsent";
    const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org`, evidence: "Requested audit" });
    qualifySalesLead(lead.id, `${name}@example.org`, "Buyer requested an offer", { requestedAt: Date.now() }, "owner@example.org");
    const draft = defaultSalesDraft(lead.id, "AUD");
    const account = "owner@example.org";
    if (sent) {
      claimSalesMail(draft.id, account, true);
      finishSalesMail(draft.id);
    }
    const db = new Database(path.join(home, "sales.db"));
    try { db.prepare("UPDATE sales_messages SET body=? WHERE id=?").run("We offer a fixed-scope supplier price-change audit for AUD $299.00.", draft.id); }
    finally { db.close(); }
    const original = salesLead(lead.id).messages;
    expect(() => claimSalesMail(draft.id, account, true)).toThrow();
    const request = { action: "replace-draft", id: lead.id, draftId: draft.id };
    if (sent) {
      await expect(salesService(request)).rejects.toThrow();
      expect(salesLead(lead.id).messages).toEqual(original);
      continue;
    }
    await salesService(request);
    const [replacement] = salesLead(lead.id).messages;
    expect(replacement.id).not.toBe(draft.id);
    expect(replacement.state).toBe("draft");
    expect(replacement.body).toContain("AUD currency");
    expect(replacement.body).toContain(`I accept quote ${replacement.id}`);
    expect(() => claimSalesMail(draft.id, account, true)).toThrow();
    expect(() => claimSalesMail(replacement.id, account, false)).toThrow();
    expect(claimSalesMail(replacement.id, account, true).body).toBe(replacement.body);
  }
});

it("does not treat a Chief's freeform or conflicting price as the approved AUD 299 offer", async () => {
  const terms = { ...first.terms, supplierAudits: true, customerReplies: true, inboundOnly: false };
  expect((await post({ ...first, terms })).status).toBe(200);
  const customer = (name: string) => {
    const { lead } = addSalesLead({ organization: name, sourceUrl: `https://${name}.example.org`, evidence: "Requested audit" });
    qualifySalesLead(lead.id, `${name}@example.org`, "Buyer requested an offer", { requestedAt: Date.now() }, "owner@example.org");
    return lead.id;
  };
  const valid = defaultSalesDraft(customer("approved"));
  const cheaper = draftSalesMail(customer("cheaper"), "Audit", "We can do this audit for AUD $99.");
  const conflicting = draftSalesMail(customer("conflict"), "Supplier price-change audit",
    `${valid.body.replace("with approved.", "with conflict.")}\nActually AUD $99.`, undefined,
    { currency: "USD", version: "standard" });
  for (const draft of [cheaper, conflicting]) {
    expect(() => claimSalesMail(draft.id, "owner@example.org", true)).toThrow(/revision 1.*AUD 299/);
  }
  expect(claimSalesMail(valid.id, "owner@example.org", true).body).toBe(valid.body);
});

it.each([[0, 0], [10, 1000], [30, 2500]])("caps the existing growth share at %i percent", async (growthPercent, expected) => {
  expect((await post({ ...first, terms: { ...first.terms, growthPercent } })).status).toBe(200);
  withFinanceDatabase((db, finance) => {
    finance.saveBudget({ seedCents: 1000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    finance.confirm({ reference: "audit", agent: "chief-of-staff", statementId: "bank", amountCents: 110000, receivedAt: Date.now() - 1000 });
    const growth = growthAccounting(db);
    growth.accept({ reference: "audit", customerId: "buyer", kind: "audit", period: null,
      evidence: "Accepted report", acceptedAt: Date.now(), deliveryCostCents: 0, gstCents: 0 });
    const sourceFingerprint = growthCostFingerprint();
    if (!sourceFingerprint) throw new Error("Expected verified costs.");
    growth.reconcile({ evidence: "Verified statement", cashExpensesCents: 0, laborCents: 0, holdsCents: 0,
      otherCommitmentsCents: 0, reconciledAt: Date.now(), sourceFingerprint, usdRateCents: 160 });
    expect(finance.cashCapital().capital.growthAvailableCents).toBe(0);
    recordOwnerPayout({ id: "fixture-payout", amountCents: 100000, at: Date.now(),
      evidence: "Fixture receiving statement", verified: true });
    expect(finance.cashCapital().capital).toMatchObject({ growthAllocationCents: expected, growthAvailableCents: expected });
  });
});

it("rechecks Owner pauses at mail dispatch and purchase approval, not when recording an existing payment", async () => {
  for (const id of ["alpha", "beta", "chief-of-staff"]) {
    await createConfiguredAgent({ id, name: id, instructions: "Review work.", openRouterKey: "fixture" });
  }
  const change = async (path: string, body: object) => {
    const response = await fetch(`${origin}/api/${path}`, { method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect(response.status).toBe(200);
  };
  const { lead } = addSalesLead({ organization: "Approved", sourceUrl: "https://approved.example.org", evidence: "Requested audit" });
  qualifySalesLead(lead.id, "buyer@example.org", "Buyer requested an offer", { requestedAt: Date.now() }, "owner@example.org");
  const mail = claimSalesMail(defaultSalesDraft(lead.id).id, "owner@example.org", true);
  withFinance(finance => {
    finance.saveBudget({ seedCents: 5000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    for (const agent of ["alpha", "beta"]) finance.propose({ id: agent, agent, merchant: "Data shop",
      checkout: "https://example.com/checkout", reason: "Data for an audit", amountCents: 800, expectedRevenueCents: 2000 });
  });
  await change("agents/alpha/pause", { scope: "business" });
  const approve = (id: string) => withFinance(finance => finance.decide(id, "approved"));
  expect(() => approve("alpha")).toThrow(/Business paused/i);
  expect(approve("beta").status).toBe("approved");
  await change("agents/chief-of-staff/pause", {});
  expect(mail.beforeSend).toThrow(/Agent paused/i);
  await change("fleet/pause", { paused: true });
  await change("agents/chief-of-staff/resume", {});
  expect(mail.beforeSend).toThrow(/Fleet paused/i);
  expect(withFinance(finance => finance.decide("beta", "paid", 800)).status).toBe("paid");
  await change("fleet/pause", { paused: false });
  expect(mail.beforeSend).not.toThrow();
  expect(() => approve("alpha")).toThrow(/Business paused/i);
});

it("counts prior approvals and payments across agents and mandate revisions", async () => {
  expect((await post(first)).status).toBe(200);
  withFinance(finance => {
    finance.saveBudget({ seedCents: 5000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    for (const agent of ["alpha", "beta"]) finance.propose({ id: agent, agent, merchant: "Data shop",
      checkout: "https://example.com/checkout", reason: "Data for an audit", amountCents: 800, expectedRevenueCents: 2000 });
    finance.decide("alpha", "approved");
    expect(() => finance.decide("beta", "approved")).toThrow(/revision 1.*monthly ceiling/i);
    finance.decide("alpha", "paid", 800);
  });
  expect((await post({ ...first, expectedRevision: 1 })).status).toBe(200);
  expect(() => withFinance(finance => finance.decide("beta", "approved"))).toThrow(/revision 2.*monthly ceiling/i);
  expect(withFinance(finance => finance.budget()).committedCents).toBe(800);
});

it("keeps recorded-only authority until adoption and applies narrower limits to pending purchases", async () => {
  installLegacyDecision({ version: 2, terms: JSON.stringify({ ...first.terms, monthlyAudCents: 0 }) });
  withFinance(finance => {
    finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 });
    for (const id of ["earlier", "pending"]) finance.propose({ id, agent: "alpha", merchant: "Data shop",
      checkout: "https://example.com/checkout", reason: "Data for an audit", amountCents: 500, expectedRevenueCents: 1200 });
    expect(finance.decide("earlier", "approved").status).toBe("approved");
  });
  expect((await post({ ...first, expectedRevision: 1, terms: { ...first.terms, monthlyAudCents: 0 } })).status).toBe(200);
  const approve = () => withFinance(finance => finance.decide("pending", "approved"));
  expect(approve).toThrow(/mandate revision 2.*monthly ceiling/i);
  expect((await post({ ...first, expectedRevision: 2, terms: { ...first.terms, reserveAudCents: 2000 } })).status).toBe(200);
  expect(approve).toThrow(/mandate revision 3.*reserve/i);
  expect(withFinance(finance => finance.budget()).committedCents).toBe(500);
  expect((await post({ ...first, expectedRevision: 3 })).status).toBe(200);
  expect(approve().status).toBe("approved");
});

it("keeps the original policy until the Owner confirms the replacement and retains both after restart", async () => {
  installLegacyDecision();
  const before = await (await read()).json();
  expect(before.policyVersion).toBe(3);
  expect(before.current).toMatchObject({
    revision: 1, confirmedAt: 1700000000000, policyVersion: 1, terms: first.terms,
    fields: { manageTeams: { label: "Organise exclusive Teams and manage Businesses" } },
  });
  expect(before.current.restrictions).toContain("Honour commitments before closure. Respect Team capacity and require review before retirement.");
  const replacement = { ...first, expectedRevision: 1 };
  expect((await post({ ...replacement, policyVersion: 1 })).status).toBe(400);
  expect((await post(first)).status).toBe(409);
  expect((await (await read()).json()).current).toEqual(before.current);
  expect((await post(replacement)).status).toBe(200);
  await stop();
  await start();
  const restored = await (await read()).json();
  expect(restored.current).toMatchObject({ revision: 2, policyVersion: 3, terms: first.terms });
  expect(restored.previous).toEqual([before.current]);
});

it("shows the confirmed labels and restrictions separately from the replacement in Settings", async () => {
  installLegacyDecision();
  const browser = await (process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    await page.goto(`${origin}/settings`);
    const panel = page.locator("#mandate");
    await panel.getByText(/Effective revision 1/).waitFor();
    const original = "Organise exclusive Teams and manage Businesses: No";
    expect(await panel.innerText()).toContain(original);
    await panel.getByRole("button", { name: "Edit mandate" }).click();
    await panel.getByRole("button", { name: "Review terms" }).click();
    const review = await panel.innerText();
    expect(review).not.toContain(original);
    expect(review).toContain("Total refunds must not exceed the original receipt");
    expect(review).toContain("Prevent duplicates, protect reserves and hold disputed or uncertain cases");
    expect(review).toContain("repeated role-specific findings on comparable assignments");
    expect(review).toContain("Exclude lack of work, outages and upstream failures");
    expect(review).toMatch(/try improvement or reassignment.*recheck the evidence.*strongest case for keeping the Worker.*Principal adjudicates/s);
    expect(review).toContain("Keep the Worker on a tie or weak evidence");
    expect(review).toMatch(/After an adverse ruling.*stop new work.*settle or transfer.*remove active access.*preserve required history/s);
    await panel.getByRole("button", { name: "Confirm mandate" }).click();
    await panel.getByText(/Effective revision 2/).waitFor();
    await page.reload();
    const history = panel.locator("details").filter({ hasText: "Revision 1" });
    await history.locator("summary").click();
    expect(await history.innerText()).toContain(original);
    expect(await history.innerText()).toContain("Respect Team capacity and require review before retirement.");
    expect(await history.innerText()).not.toContain("Total refunds");
    expect(await history.innerText()).not.toContain("role-specific findings");
  } finally {
    await browser.close();
  }
});

it.each([{ version: 99 }, { terms: "{}" }, { terms: "{" }, { time: -1 }])(
  "blocks reads and writes on unknown or corrupt history %j", async (corruption) => {
    installLegacyDecision(corruption);
    const db = new Database(path.join(home, "operating-mandate.db"));
    try {
      db.prepare("INSERT INTO decisions VALUES (2, 1700000001000, 2, ?)").run(JSON.stringify(first.terms));
    } finally {
      db.close();
    }
    expect((await read()).status).toBe(503);
    expect((await post({ ...first, expectedRevision: 2 })).status).toBe(503);
  },
);

it("rejects unconfirmed, invalid and foreign requests and resolves a lost response only once", async () => {
  for (const input of [
    { ...first, confirm: false }, { ...first, policyVersion: 0 },
    { ...first, terms: { ...first.terms, monthlyUsdCents: -1 } },
    { ...first, terms: { ...first.terms, borrowing: true } },
    { ...first, terms: { ...first.terms, reserveAudCents: undefined } },
  ]) expect((await post(input)).status).toBe(400);
  expect((await post(first, "https://example.test")).status).toBe(403);
  expect((await (await read()).json()).current).toBeNull();
  const responses = await Promise.all([post(first), post(first)]);
  expect(responses.map(result => result.status)).toEqual([200, 200]);
  const other = { ...first, terms: { ...first.terms, research: false } };
  expect((await post(other)).status).toBe(409);
  expect(await (await read()).json()).toMatchObject({ current: { revision: 1, terms: first.terms }, previous: [] });
});

it("returns the exact confirmed terms, including zeros, and prior decisions after restart", async () => {
  expect((await post(first)).status).toBe(200);
  const saved = await (await read()).json();
  expect(saved.current).toMatchObject({ revision: 1, policyVersion: 3, confirmedAt: expect.any(Number) });
  expect(saved.current.terms).toEqual(first.terms);
  const second = { ...first, expectedRevision: 1, terms: { ...first.terms, monthlyAudCents: 0, reserveAudCents: 1000 } };
  expect((await post(second)).status).toBe(200);
  await stop();
  await start();
  const restored = await (await read()).json();
  expect(restored.current.revision).toBe(2);
  expect(restored.current.terms).toEqual(second.terms);
  expect(restored.previous).toEqual([saved.current]);
});

it("keeps an existing Chief's approvals without adopting a mandate on upgrade", async () => {
  const dir = agentDirectory("chief-of-staff");
  fs.mkdirSync(dir, { recursive: true });
  const profile = JSON.stringify({
    name: "Chief of Staff", instructions: "", keyEnv: "ARCHIPELAGO_KEY_CHIEF",
    lifetimeLimitNanos: 0, dailyLimitNanos: 0, maxTurns: 1,
  });
  fs.writeFileSync(path.join(dir, "agent.json"), profile);
  const result = await read();
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ current: null, previous: [] });
  expect(fs.readFileSync(path.join(dir, "agent.json"), "utf8")).toBe(profile);
});

it("blocks a real queued Job for a newly created agent after the Owner removes the fleet allowance", async () => {
  const terms = { ...first.terms, manageTeams: true, monthlyUsdCents: 500 };
  expect((await post({ ...first, terms })).status).toBe(200);
  const directory = await createConfiguredAgent({ id: "new-team", name: "New Team",
    instructions: "The original Chief approved this work.", openRouterKey: "fixture" });
  const db = new Database(stateFile(directory));
  const jobId = new JobStore(db).enqueue("Continue the approved research.");
  db.close();
  expect((await post({ ...first, expectedRevision: 1 })).status).toBe(200);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", origin);
  const dispatched: string[] = [];
  vi.stubGlobal("fetch", async (input: URL | string) => {
    dispatched.push(String(input));
    return new Response(null, { status: 403 });
  });
  try {
    expect(await work("new-team")).toMatchObject({ jobId, error: expect.stringMatching(/mandate revision 2.*USD/) });
    expect(dispatched).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
  const job = await (await fetch(`${origin}/api/jobs/new-team/${jobId}`)).json();
  expect(job.attempts).toEqual([]);
});
