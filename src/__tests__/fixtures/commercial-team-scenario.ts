import Database from "better-sqlite3";
import fs from "node:fs";
import { expect } from "vitest";
import { reviewWorkerProposal } from "../../commerce/business-review.js";
import { growthWorkerActive,reserveGrowthWorker,reserveGrowthWorkerInTransaction } from "../../commerce/growth-service.js";
import { agentDirectory } from "../../fleet-paths.js";
import { loadAgent,stateFile } from "../../local-config.js";
import { withFinanceDatabase } from "../../manual-finance.js";
import { JobStore } from "../../state/jobs.js";
import { prepareWorkerCreation,publishWorkerCreation,workerCreation } from "../../worker-approval.js";
import type { BusinessSalesFixture } from "./business-sales-fixture.js";
import type { CustomerScenario } from "./commercial-customer-scenario.js";

export async function exerciseCommercialTeam(fixture: BusinessSalesFixture, customerScenario: CustomerScenario) {
  const { origin, page, post, payment, growth } = fixture;
  const { lead, initialTerms, freshMonitoring, appendReply } = customerScenario;
    await page.reload();
    await page.getByRole("heading", { name: "Repeat paid work", exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/work?view=sales`);
    await appendReply("<third-accept@example.net>", "We accept a new AUD 299 comparison with fresh AUD price lists.");
    expect((await post({ ...freshMonitoring, replyId: "<third-accept@example.net>", after: "sku,unit_price\nABC,15.00" })).status).toBe(400);
    const contract = { version: 2, supplier: "Fixture supplier", unit: "each", currency: "AUD", rowLimit: 1000,
      before: { sku: "code", price: "price" }, after: { sku: "item", price: "each" } };
    const third = await (await post({ ...initialTerms, currency: "AUD", contract, replyId: "<third-accept@example.net>", before: "price,code\n13.50,ABC", after: "item,each\nABC,15.00" })).json();
    expect(third).toMatchObject({ amountCents: 29900, catalog: { currency: "AUD", contract } });
    expect((await payment({ action: "confirm", id: third.id, statementId: "third-bank", amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(200);
    const thirdDelivery = await (await post({ action: "draft-delivery", id: lead.id, orderId: third.id })).json();
    expect(thirdDelivery.body).toContain("sku,old_aud_unit_price,new_aud_unit_price");
    expect(thirdDelivery.body).toContain("ABC,13.50,15.00");
    const proposalJob = "fixture-worker-proposal";
    const proposal = { name: "Funded Worker", instructions: "Prepare the approved report.", business: {
      availableBudget: 100, maxLoss: 200, candidates: [{ method: 9, plan: 1, evidence: "funded",
        evidenceRef: third.invoiceId, assessedOn: new Date().toISOString().slice(0, 10),
        expectedReceipts: 1000, downsideReceipts: 0, maxSpend: 100, workerCap: 100, daysToCash: 14,
        costs: { workerOpenRouter: 100, managementOpenRouter: 0, acquisition: 0, tools: 0, fees: 0,
          refunds: 0, laborAndSupport: 0, other: 0 } }],
    } };
    const chiefDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    try {
      new JobStore(chiefDb, false).enqueueOnce(proposalJob, "Review funded work.",
        `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
      chiefDb.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,model,status,answered,cost_nanos)
        VALUES ('fixture-approval-cost',?,?, 'agent_turn','fixture','actual',1,0)`).run(new Date().toISOString(), proposalJob);
    } finally { chiefDb.close(); }
    expect((await growth({ action: "reconcile", evidence: "Fixture charges and dated AUD conversion", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const reservation = { jobId: "fixture-worker-proposal", agentId: "fixture-worker", method: 9,
      reference: third.invoiceId, maxSpend: 100 };
    expect(() => withFinanceDatabase((db, finance) => db.transaction(() => {
      expect(reserveGrowthWorkerInTransaction(db, finance, reservation)).toBe(true);
      throw new Error("Fixture creation intent rolled back");
    }).immediate())).toThrow("Fixture creation intent rolled back");
    expect((await (await growth()).json()).workers).toEqual([]);
    const review = reviewWorkerProposal(proposalJob);
    if (review?.kind !== "business") throw new Error("Expected funded business proposal.");
    const approval = { jobId: proposalJob, fingerprint: review.fingerprint, method: 9, plan: 1, lessonIds: [] };
    const input = { id: "fixture-worker", name: proposal.name, instructions: proposal.instructions, openRouterKey: "fixture-model" };
    const prepared = prepareWorkerCreation(input, approval);
    expect(prepared.reserved).toBe(true);
    expect(workerCreation(proposalJob)).toMatchObject({ confirmedAt: null, reserved: true });
    expect(fs.existsSync(agentDirectory("fixture-worker"))).toBe(false);
    expect(prepareWorkerCreation(input, approval)).toMatchObject({ reserved: true });
    await expect(publishWorkerCreation(prepared, input.openRouterKey)).resolves.toBe("created");
    expect(loadAgent(agentDirectory("fixture-worker")).proposalJobId).toBe(proposalJob);
    expect(growthWorkerActive("fixture-worker")).toBe(true);
    expect((await (await growth()).json()).workers).toMatchObject([{ agentId: "fixture-worker", amountCents: 160 }]);
    expect(() => reserveGrowthWorker({ jobId: "another-proposal", agentId: "other-worker", method: 9,
      reference: third.invoiceId, maxSpend: 100 })).toThrow();
    const beforeReversalSends = fixture.sends;
    expect((await payment({ action: "reverse", id: third.id, reason: "Fixture reversal", confirmed: true })).status).toBe(200);
    expect(growthWorkerActive("fixture-worker")).toBe(false);
    expect((await post({ action: "send", id: thirdDelivery.id, approved: true })).status).toBe(400);
    expect(fixture.sends).toBe(beforeReversalSends);
    await appendReply("<fourth-accept@example.net>", "We accept another AUD 299 comparison.");
    const fourth = await (await post({ ...initialTerms, currency: "AUD", contract, replyId: "<fourth-accept@example.net>",
      before: "price,code\n15.00,ABC", after: "item,each\nABC,16.00" })).json();
    expect(fourth).toMatchObject({ amountCents: 29900 });
    expect((await payment({ action: "confirm", id: fourth.id, statementId: "fourth-bank", amount: "299.00", date: "2026-12-06", confirmed: true })).status).toBe(200);
    const retireJob = "fixture-retired-proposal";
    const retiredProposal = { ...proposal, name: "Unpublished Worker", business: { ...proposal.business,
      candidates: proposal.business.candidates.map(candidate => ({ ...candidate, evidenceRef: fourth.invoiceId })) } };
    const retireDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    try {
      new JobStore(retireDb, false).enqueueOnce(retireJob, "Review funded work.", `\`\`\`worker-proposal\n${JSON.stringify(retiredProposal)}\n\`\`\``);
      retireDb.prepare(`INSERT INTO provider_usage(attempt_id,started_at,job_id,purpose,model,status,answered,cost_nanos)
        VALUES ('fixture-retirement-cost',?,?, 'agent_turn','fixture','actual',1,0)`).run(new Date().toISOString(), retireJob);
    } finally { retireDb.close(); }
    expect((await growth({ action: "reconcile", evidence: "Fixture charges including the new work", cashExpensesCents: 2200,
      laborCents: 3000, holdsCents: 5000, otherCommitmentsCents: 0, usdRateCents: 160, approved: true })).status).toBe(200);
    const retireReview = reviewWorkerProposal(retireJob);
    if (retireReview?.kind !== "business") throw new Error("Expected funded proposal for retirement.");
    const retireApproval = { ...approval, jobId: retireJob, fingerprint: retireReview.fingerprint };
    const retiring = prepareWorkerCreation({ ...input, id: "unpublished-worker", name: retiredProposal.name }, retireApproval);
    expect(retiring.reserved).toBe(true);
    expect((await payment({ action: "reverse", id: fourth.id, reason: "Fixture withdrawal", confirmed: true })).status).toBe(200);
    await expect(publishWorkerCreation(retiring, input.openRouterKey)).rejects.toThrow("owner resolution");
    await page.goto(`${origin}/inbox/worker-proposals/${retireJob}`);
    await page.getByRole("button", { name: "Retire unpublished approval" }).waitFor();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Retire unpublished approval" }).click();
    await page.getByText("This Worker approval was retired.").waitFor();
    expect(workerCreation(retireJob)?.retiredAt).toEqual(expect.any(Number));
    expect(fs.existsSync(agentDirectory("unpublished-worker"))).toBe(false);
    expect((await (await growth()).json()).workers).toEqual(expect.arrayContaining([
      expect.objectContaining({ jobId: retireJob, amountCents: 160, actualCents: 0, closedAt: expect.any(Number) }),
    ]));
    const proposalDb = new Database(stateFile(agentDirectory("chief-of-staff")));
    const pendingIds = Array.from({ length: 30 }, (_, index) => `fixture-inbox-proposal-${String(index).padStart(2, "0")}`);
    try {
      const jobs = new JobStore(proposalDb, false);
      const dueAt = jobs.get(retireJob)?.dueAt ?? 0;
      jobs.enqueueOnce("fixture-malformed-proposal", "Review another Worker.", "```worker-proposal\n{bad json}\n```");
      for (const id of pendingIds) {
        jobs.enqueueOnce(id, "Review another Worker.", `\`\`\`worker-proposal\n${JSON.stringify(proposal)}\n\`\`\``);
        proposalDb.prepare("UPDATE agent_jobs SET due_at=? WHERE id=?").run(dueAt - 1, id);
      }
    } finally { proposalDb.close(); }
    const inbox = await (await fetch(`${origin}/api/inbox/proposals`)).json();
    expect(inbox.proposals.map((item: { id: string }) => item.id)).toEqual([...pendingIds].reverse());
    const overview = await (await fetch(`${origin}/api/chief/overview`)).json();
    expect(overview.attention.filter((item: { href: string }) => item.href.startsWith("/inbox/worker-proposals/"))
      .map((item: { href: string }) => item.href)).toEqual([...pendingIds].reverse().map(id => `/inbox/worker-proposals/${id}`));
    await page.goto(`${origin}/work?view=sales`);
  return { thirdDelivery };
}
export type TeamScenario = Awaited<ReturnType<typeof exerciseCommercialTeam>>;
