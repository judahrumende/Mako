import { expect, it } from "vitest";
import { chiefConstitution, evaluateChiefDecision, researchAllocation } from "../commerce/chief-constitution.js";

const proposal = () => ({
  at: Date.parse("2026-12-19T12:00:00Z"), state: "active" as const,
  cash: { fundsAudCents: 2000, committedAudCents: 0, reserveAudCents: 1000 },
  limits: { modelRemaining: 100, modelRequested: 20, connectorRemaining: 50, connectorRequested: 10 },
  action: "research" as const, spendAudCents: 0,
  proof: { verifiedNetUsdCents: 0, repeatablePayments: 0, feasibleSlots: 2, uncertainty: "No buyers yet", counterexample: "Test one eligible buyer", tenfoldExperiment: "Compare two messages at same cost", fasterPaymentTest: "Test shorter quote", deliveryStress: "Can two staff handle tenfold volume?" },
  claims: { guaranteed: false, fabricatedDemand: false, expansion: false },
});

it("exposes a stable dated revision and initial effort bands", () => {
  expect(chiefConstitution().revision).toBe(chiefConstitution().revision);
  expect(researchAllocation()).toMatchObject({ high: 70, middle: 20, low: 10 });
  expect(evaluateChiefDecision(proposal())).toMatchObject({ allowed: true, revision: chiefConstitution().revision });
});

it("blocks unsafe decisions and protects the reserve even with zero buyers", () => {
  const base = proposal();
  expect(evaluateChiefDecision({ ...base, spendAudCents: 1001 }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, cash: { ...base.cash, reserveAudCents: 0 }, spendAudCents: 1001 }).allowed).toBe(false);
  expect(evaluateChiefDecision(base).effectAuthority).toBe("not-granted");
  expect(evaluateChiefDecision({ ...base, at: 0 }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, limits: { ...base.limits, modelRequested: 101 } }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, limits: { ...base.limits, connectorRequested: 51 } }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, state: "paused" }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, state: "lockdown" }).allowed).toBe(false);
  for (const key of ["guaranteed", "fabricatedDemand", "expansion"] as const)
    expect(evaluateChiefDecision({ ...base, claims: { ...base.claims, [key]: true } }).allowed).toBe(false);
});

it("requires uncertainty and tests even after a missed goal", () => {
  const base = proposal();
  for (const key of ["uncertainty", "counterexample", "tenfoldExperiment", "fasterPaymentTest", "deliveryStress"] as const)
    expect(evaluateChiefDecision({ ...base, proof: { ...base.proof, [key]: "" } }).allowed).toBe(false);
  expect(evaluateChiefDecision({ ...base, missedGoal: true })).toMatchObject({ allowed: true, preserveMiss: true });
});

it("requires outcome and capacity evidence for shifts and keeps recurring receipts separate", () => {
  expect(() => researchAllocation({ high: 50, middle: 30, low: 20, reason: "", verifiedPayments: 0, remainingSlots: 2 })).toThrow();
  expect(researchAllocation({ high: 50, middle: 30, low: 20, reason: "Middle offer paid twice; high slots full", verifiedPayments: 2, remainingSlots: 0 }))
    .toMatchObject({ high: 50, middle: 30, low: 20, recurringReceiptsSeparate: true });
});

it("resolves the admitted revision and rejects a changed pin", async () => {
  const { pinnedChiefConstitutionPrompt, chiefReviewDecision } = await import("../commerce/chief-constitution.js");
  const prompt = "Chief constitution revision " + chiefConstitution().revision + "\nReview";
  expect(pinnedChiefConstitutionPrompt("commercial-chief-123", prompt)).toContain("Future receipts can be zero");
  expect(() => pinnedChiefConstitutionPrompt("commercial-chief-123", "Chief constitution revision changed\nReview")).toThrow();
  expect(chiefReviewDecision({ corrections: 0, paidUndelivered: 1, verifiedAcceptedAudCents: 5000, readyToDraft: 3 }).priority).toBe("fulfilment");
  expect(chiefReviewDecision({ corrections: 0, paidUndelivered: 0, verifiedAcceptedAudCents: 5000, readyToDraft: 3 }).priority).toBe("verified-outcomes");
});
