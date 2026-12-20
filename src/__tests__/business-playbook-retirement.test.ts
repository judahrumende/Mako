import Database from "better-sqlite3";
import fs from "node:fs";
import { chromium } from "playwright";
import { describe,expect,it,vi } from "vitest";
import { agentDirectory } from "../fleet-paths.js";
import { growthAccounting } from "../growth-accounting.js";
import { createConfiguredAgent,stateFile } from "../local-config.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { recordChiefActivity } from "../state/chief-activity.js";
import { JobStore } from "../state/jobs.js";
import { workerCreation } from "../worker-approval.js";
import { useBusinessPlaybookFixture } from "./fixtures/business-playbook.js";

describe("business playbook", () => {
  const fixture = useBusinessPlaybookFixture();
  it("offers explicit retirement only for a legacy approval with no publication or cost evidence", async () => {
    vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
    vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
    let origin = await fixture.start();
    const pending = "abandoned-legacy";
    const charged = "charged-legacy";
    const occupied = "occupied-legacy";
    const previous = "previous-legacy";
    const published = "published-legacy";
    const moved = "moved-legacy";
    const liable = "liable-legacy";
    const closed = "closed-legacy";
    const retiredBeforeUpgrade = "retired-before-upgrade";
    const zeroCostEvidence = "zero-cost-evidence";
    const cardLiability = "card-liability";
    const blocked = [charged, occupied, previous, moved, liable, closed, zeroCostEvidence, cardLiability];
    const proposals = [pending, published, retiredBeforeUpgrade, ...blocked];
    const chief = await createConfiguredAgent({
      id: "chief-of-staff", name: "Chief of Staff", instructions: "Plan work.", openRouterKey: "fixture-key",
    });
    const chiefDb = new Database(stateFile(chief));
    try {
      const jobs = new JobStore(chiefDb, false);
      for (const id of proposals) jobs.enqueueOnce(id, "Propose a Worker.",
        `\`\`\`worker-proposal\n${JSON.stringify({ name: id, instructions: "Plan work." })}\n\`\`\``);
      recordChiefActivity(chiefDb, previous, "created");
    } finally { chiefDb.close(); }
    withFinanceDatabase(db => {
      const accounting = growthAccounting(db);
      for (const id of proposals) accounting.reserveWorker(id, id, `${id}-funding`, 160);
      accounting.recordWorkerCost(charged, 25, "Fixture bank cost.");
      accounting.recordWorkerCost(zeroCostEvidence, 0, "Prior cost review.");
      accounting.closeWorker(closed);
      accounting.closeWorker(retiredBeforeUpgrade);
      db.exec(`CREATE TABLE legacy_worker_approval_retirements (
        jobId TEXT PRIMARY KEY REFERENCES growth_worker_commitments(jobId), retiredAt INTEGER NOT NULL
      )`);
      db.prepare("INSERT INTO legacy_worker_approval_retirements VALUES (?,?)").run(retiredBeforeUpgrade, Date.now());
      db.prepare("INSERT INTO bank_card_routes VALUES (?,?,'fixture-card',25)").run(`${cardLiability}-invoice`, cardLiability);
      db.prepare(`INSERT INTO purchase_requests VALUES (?, ?, 'Fixture merchant', 'https://example.test/checkout',
        'Fixture unpaid purchase', 25, 100, 'approved', ?, NULL)`).run(`${liable}:order`, liable, Date.now());
    });
    for (const [id, proposalJobId] of [[published, published], ["different-legacy", moved], [occupied, undefined]] as const) {
      await createConfiguredAgent({ id, proposalJobId, name: id, instructions: "Plan work.", openRouterKey: "fixture-key" });
    }

    const detail = async (id: string) => {
      const response = await fetch(`${origin}/api/playbook-proposals/${id}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    const retire = (id: string, approved = true, source = origin) => fetch(`${origin}/api/playbook-proposals/${id}`, {
      method: "POST", headers: { Origin: source, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retire", approved }),
    });
    const inbox = async () => (await (await fetch(`${origin}/api/inbox/proposals`)).json()).proposals;
    const requestedSetup = () => fetch(`${origin}/api/agents`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id: pending, name: "Not the approved name", instructions: "Plan work.", openRouterKey: "fixture-key",
        proposalApproval: { jobId: pending, fingerprint: "0".repeat(64), method: 1, plan: 1, lessonIds: [] } }),
    });

    expect(await detail(pending)).toMatchObject({ kind: "creation", state: "needs_review", id: pending, reason: "legacy_commitment", canRetire: true });
    expect((await (await requestedSetup()).json()).error).toContain("cannot be resumed");
    expect(await inbox()).toContainEqual(expect.objectContaining({ id: pending, needsResolution: true }));
    const overview = await (await fetch(`${origin}/api/chief/overview`)).json();
    expect(overview.attention).toContainEqual(expect.objectContaining({ href: `/inbox/worker-proposals/${pending}`, action: "Resolve Worker approval" }));
    expect(await detail(published)).toMatchObject({ state: "created", id: published });
    expect(await detail(retiredBeforeUpgrade)).toMatchObject({ state: "retired", id: retiredBeforeUpgrade });
    expect((await retire(retiredBeforeUpgrade)).status).toBe(200);
    for (const id of blocked) {
      expect(await detail(id)).toMatchObject({ state: "needs_review", reason: "legacy_commitment", canRetire: false });
    }
    expect((await retire(pending, false)).status).toBe(400);
    expect((await retire(pending, true, "http://foreign.example")).status).toBe(403);
    for (const id of [...blocked, published]) expect((await retire(id)).ok, id).toBe(false);

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(5_000);
      await page.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
      await page.goto(`${origin}/inbox/worker-proposals/${charged}`);
      await page.getByText("Check the originating job and the Worker’s funding before taking further action.", { exact: false }).waitFor();
      expect(await page.getByRole("button", { name: "Retire unpublished approval" }).count()).toBe(0);
      await page.goto(`${origin}/inbox?group=proposals`);
      const item = page.getByRole("link", { name: `Suggested agent: ${pending}`, exact: false });
      await item.getByText("Needs review").waitFor();
      await item.click();
      await page.getByText("This older approval is missing the exact setup and can’t be resumed.", { exact: false }).waitFor();
      const retireButton = page.getByRole("button", { name: "Retire unpublished approval" });
      expect(await page.getByRole("button", { name: "Resume approved setup" }).count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      page.once("dialog", dialog => dialog.accept());
      await retireButton.click();
      await page.getByText("This Worker approval was retired.", { exact: false }).waitFor();
      await page.getByRole("link", { name: "Return to Inbox" }).click();
      await page.getByRole("link", { name: `Suggested agent: ${charged}`, exact: false }).waitFor();
      expect(await page.getByRole("link", { name: `Suggested agent: ${pending}`, exact: false }).count()).toBe(0);
    } finally { await browser.close(); }

    const audit = () => withFinanceDatabase(db => growthAccounting(db).workerCommitmentHistory());
    const afterRetirement = audit();
    expect(afterRetirement.find(row => row.jobId === pending))
      .toMatchObject({ agentId: pending, amountCents: 160, actualCents: 0, closedAt: expect.any(Number), releasedAt: expect.any(Number) });
    expect(afterRetirement.find(row => row.jobId === charged)).toMatchObject({ actualCents: 25, closedAt: null });
    expect(afterRetirement.filter(row => row.closedAt !== null && row.releasedAt === null).map(row => row.jobId))
      .toEqual([closed, retiredBeforeUpgrade]);
    expect(workerCreation(pending)).toBeUndefined();
    expect(fs.existsSync(agentDirectory(pending))).toBe(false);

    const original = fixture.servers.pop();
    if (!original) throw new Error("Missing dashboard server.");
    await new Promise<void>(resolve => { original.close(() => resolve()); original.closeAllConnections(); });
    origin = await fixture.start();
    expect(await detail(pending)).toEqual({ kind: "creation", state: "retired", id: pending });
    expect(await (await retire(pending)).json()).toEqual({ state: "retired", id: pending });
    expect(audit()).toEqual(afterRetirement);
    expect(await inbox()).not.toContainEqual(expect.objectContaining({ id: pending }));
    expect((await (await requestedSetup()).json()).error).toContain("was retired");
  });
});
