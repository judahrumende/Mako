import { describe, expect, it } from "vitest";
import { BUSINESS_PLAYBOOKS } from "../business-playbook-catalog.js";
import {
  extractWorkflowLessons, parseBusinessAssignment, parseProposalApproval, rankBusinessPlans, readWorkerProposal,
} from "../business-playbook.js";

const today = new Date().toISOString().slice(0, 10);

function candidate(method: number, plan: number, overrides: Record<string, unknown> = {}) {
  return {
    method, plan, evidence: "qualified", evidenceRef: `owner:buyer-${method}`, assessedOn: today,
    expectedReceipts: 10_000, downsideReceipts: 2_000,
    costs: { workerOpenRouter: 100, managementOpenRouter: 100, acquisition: 100, tools: 100, fees: 100,
      refunds: 100, laborAndSupport: 100, other: 100 },
    maxSpend: 900, workerCap: 100, daysToCash: 14, ...overrides,
  };
}

describe("business playbooks", () => {
  it("ships three distinct stages for the first three ranked methods and one plan for every other method", () => {
    expect(BUSINESS_PLAYBOOKS).toHaveLength(23);
    for (let method = 1; method <= 17; method++) {
      const plans = BUSINESS_PLAYBOOKS.filter(plan => plan.method === method);
      expect(plans).toHaveLength(method <= 3 ? 3 : 1);
    }
    for (const plan of BUSINESS_PLAYBOOKS.filter(plan => plan.method <= 3)) {
      expect(plan.steps.length).toBeGreaterThanOrEqual(5);
      expect(plan.cases.length).toBeGreaterThanOrEqual(4);
      expect(plan.sources.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("ranks positive eligible plans by net after all itemized costs and Chief of Staff charges", () => {
    const proposal = { name: "worker", instructions: "Do local work.", availableBudget: 2_000, maxLoss: 1_000,
      candidates: [candidate(1, 1), candidate(2, 1, { expectedReceipts: 20_000 })] };
    const ranked = rankBusinessPlans(proposal, 200);
    expect(ranked.selected?.method).toBe(2);
    expect(ranked.selected?.expectedNet).toBe(20_000 - 800 - 200);
    expect(rankBusinessPlans(proposal, null).selected).toBeNull();
  });

  it("allows an approved OpenAI worker cap of ten dollars", () => {
    const proposal = { name: "worker", instructions: "Do local work.", availableBudget: 2_000, maxLoss: 2_000,
      candidates: [candidate(1, 1, { workerCap: 1_000, maxSpend: 1_700 })] };
    expect(rankBusinessPlans(proposal, 0, Date.now(), "openai").selected?.workerCap).toBe(1_000);
    expect(rankBusinessPlans(proposal, 0).selected).toBeNull();
  });

  it("prefers a real funded audit to a speculative software plan and rechecks cash", () => {
    const proposal = { name: "worker", instructions: "Deliver funded work.", availableBudget: 2_000, maxLoss: 2_000,
      candidates: [candidate(1, 1, { expectedReceipts: 90_000 }), candidate(9, 1, { evidence: "funded", evidenceRef: "audit-invoice" })] };
    const growth = { methods: [{ method: 9, priority: 1, blocker: null }, { method: 1, priority: 8, blocker: "Await paid renewals." }],
      fundedReferences: [{ reference: "audit-invoice", methods: [9] }], reconciled: true, availableUsdCents: 900, growthUsdCents: 0 };
    expect(rankBusinessPlans(proposal, 0, Date.now(), "openai", growth).selected?.method).toBe(9);
    expect(rankBusinessPlans(proposal, 0, Date.now(), "openai", { ...growth, availableUsdCents: 899 }).selected).toBeNull();
    expect(rankBusinessPlans(proposal, 0, Date.now(), "openai", { ...growth, fundedReferences: [] }).selected).toBeNull();
  });

  it("blocks stale evidence, insufficient stage proof, unbudgeted spend, and unknown loss", () => {
    const proposal = { name: "worker", instructions: "Do local work.", availableBudget: 10, maxLoss: 0,
      candidates: [
        candidate(1, 3, { evidence: "qualified" }),
        candidate(2, 1, { assessedOn: "2020-01-01" }),
        candidate(3, 1, { maxSpend: 900 }),
      ] };
    const ranked = rankBusinessPlans(proposal, 0);
    expect(ranked.selected).toBeNull();
    expect(ranked.evaluated.every(plan => plan.blockers.length > 0)).toBe(true);
  });

  it("parses one structured Chief of Staff proposal and refuses forged or duplicate plan IDs", () => {
    const proposal = { name: "worker", instructions: "Draft a local workflow.", business: {
      availableBudget: 2_000, maxLoss: 1_000, candidates: [candidate(1, 1)],
    } };
    expect(readWorkerProposal(["```worker-proposal", JSON.stringify(proposal), "```"].join("\n"))).toMatchObject({
      kind: "business", proposal: { candidates: [{ method: 1, plan: 1 }] },
    });
    expect(readWorkerProposal("```worker-proposal\n{}\n```\n```worker-proposal\n{}\n```")).toBeUndefined();
    expect(() => parseProposalApproval({ jobId: "j", fingerprint: "x", lessonIds: [], method: 18, plan: 1 })).toThrow();
  });

  it("keeps learned notes structured, bounded, and pinned to the approved method", () => {
    const notes = [{ challenge: "Input had a missing unit.", improvement: "Ask the owner to confirm the unit.", verification: "Check the approved mapping." }];
    expect(extractWorkflowLessons(`\`\`\`workflow-lessons\n${JSON.stringify(notes)}\n\`\`\``)).toEqual(notes);
    expect(extractWorkflowLessons("```workflow-lessons\n[{\"challenge\":\"See /Users/person/customer.csv\",\"improvement\":\"bad\",\"verification\":\"x\"}]\n```")).toEqual([]);
    expect(parseBusinessAssignment({
      method: 2, plan: 3, revision: "2026-12-05.1", procedure: "Pinned plan.",
      lessons: notes, workerCapUsdCents: 100,
    })).toMatchObject({ method: 2, plan: 3, lessons: notes, workerCapUsdCents: 100 });
    expect(() => parseBusinessAssignment({
      method: 2, plan: 4, revision: "v", procedure: "x", lessons: [], workerCapUsdCents: 100,
    })).toThrow();
  });
});
