import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinanceDatabase } from "../manual-finance.js";
import { growthAccounting } from "../growth-accounting.js";
import { createGrowthPilotStore } from "../growth-pilots.js";
import { commercialChecks, decideOperation } from "../commerce/commercial-mandate.js";
import { readBusinessWorkProviderCosts } from "../commerce/business-work-provider-costs.js";
import { operationStore } from "../commerce/commercial-store.js";
import { withCommercialJobs } from "../commerce/team-dispatch.js";
import { capabilityScopeDigest, type CapabilityScope } from "../commerce/agent-capabilities.js";
import {
  type BusinessEffectBinding, beginBusinessEffect, businessWorkClaims, completeBusinessWork, confirmBusinessEffect,
  dispatchBusinessWork, startBusinessWork, recordBusinessWorkEvidenceReference,
} from "../commerce/work-claims.js";
import { offerQualifiedBusinessWork } from "./helpers/qualified-business-work.js";

// Regression for #758: a receipt whose identity matches the accepted work must not, by itself,
// become a verified outcome or carry settlement, cost or revenue facts. Only an identity-bound
// evidence reference may be recorded.

const subject = { kind: "thread", id: "receipt-trust-thread" };
const business = "method-5-plan-1-v1";
const output = "Verified receipt trust report.";
const qualityDigest = createHash("sha256").update(output).digest("hex");
const intentHash = "a".repeat(64);
const paymentFields = ["accepted", "settled", "reversed", "currency", "costCurrency", "revenueNanos", "costNanos",
  "ownerCorrection", "failureSeverity", "scope", "receipt", "amount", "revenue", "cost", "payment"];

async function setup() {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
  const instructions = "Review the local fixture only.";
  const chief = await createConfiguredAgent({ id: "chief-of-staff", name: "chief-of-staff", instructions, openRouterKey: "fixture" });
  writeFileSync(join(chief, "agent.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(chief, "agent.json"), "utf8")),
    providerChain: ["chatgpt", "openai"], unattended: { maxRequestNanos: 10000000 } }));
  const businessAssignment = { method: 5, plan: 1, revision: "v1", procedure: instructions, lessons: [], workerCapUsdCents: 100 };
  const jobId = "approved-mira";
  const dir = await createConfiguredAgent({ id: "mira", name: "mira", instructions, openRouterKey: "fixture",
    businessAssignment, proposalJobId: jobId });
  const file = join(dir, "agent.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")),
    providerChain: ["chatgpt", "openai"], unattended: { maxRequestNanos: 10000000 } }));
  withFinanceDatabase((db, finance) => {
    const pilots = createGrowthPilotStore(db, finance);
    const pilot = pilots.issue({ id: "mira", customerId: "mira", buyerEmail: "mira@example.org", kind: "product",
      ownerConfirmed: true, customerEvidence: "Fixture buyer", rightsConfirmed: true, refundableTermsAgreed: true },
    { productPreorderReady: true, softwareReady: false });
    pilots.settle("mira", { statementId: "mira", amountCents: pilot.amountCents, receivedAt: Date.now() });
    growthAccounting(db).reserveWorker(jobId, "mira", pilot.reference, 100);
    db.exec(`CREATE TABLE IF NOT EXISTS worker_approvals(jobId TEXT PRIMARY KEY, agentId TEXT UNIQUE,
      request TEXT, assignment TEXT, reference TEXT, reserved INTEGER, confirmedAt INTEGER, retiredAt INTEGER)`);
    const request = { id: "mira", name: "mira", instructions, provider: "openai",
      approval: { jobId, fingerprint: "fixture", lessonIds: [], method: 5, plan: 1 } };
    db.prepare("INSERT INTO worker_approvals VALUES(?,?,?,?,?,1,1,NULL)")
      .run(jobId, "mira", JSON.stringify(request), JSON.stringify(businessAssignment), pilot.reference);
  });
  withFinanceDatabase((_, finance) => {
    finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
    finance.saveBudget({ seedCents: 10000, reserveCents: 1000, reinvestPercent: 50, minimumReturnPercent: 200 });
  });
  expect(commercialChecks().blockers).toEqual([]);
  decideOperation(true, 0, true);
  return { binding: { provider: "openai", account: "merchant-a", operationId: "operation-12",
    reservationId: "reservation-5", executorId: "mira", intentHash } satisfies BusinessEffectBinding & { executorId: string; intentHash: string } };
}

// Drives one live, confirmed and completed Business work unit through the real claim, effect and Job lifecycle.
function completedLiveWork(binding: BusinessEffectBinding) {
  offerQualifiedBusinessWork("mira", { businessId: business, subject, ownerId: "mira", action: "review",
    revision: "v1", eligible: ["mira"], prompt: "Review the receipt fixture.", dueAt: 1000 });
  const claim = dispatchBusinessWork(business, "mira", 1000)!;
  expect(claim).toBeDefined();
  startBusinessWork("mira", claim.jobId, 1001);
  beginBusinessEffect(claim, 1002, binding);
  withCommercialJobs("mira", jobs => {
    const now = Date.now() + 1000, running = jobs.claim(now, now + 300_000, true, claim.jobId);
    if (!running) throw Error("Fixture Job did not claim.");
    jobs.complete(running, output);
  });
  const job = withCommercialJobs("mira", jobs => jobs.get(claim.jobId))!;
  return { claim, job };
}

function scopeOf(job: { capabilityScopeJson: string | null }): CapabilityScope {
  return JSON.parse(job.capabilityScopeJson!) as CapabilityScope;
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "receipt-trust-"));
  vi.stubEnv("ARCHIPELAGO_HOME", join(root, "fleet"));
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("does not trust a legacy receipt's accepted, settled or cost fields without authoritative backing",async () => {
  const { binding } = await setup();
  const { claim, job } = completedLiveWork(binding);
  // Legacy shape: identity matches the accepted work, but the receipt carries settlement and money facts
  // and no origin, scope digest or provider identity that an authoritative adapter would have written.
  const legacyReceipt = {
    version: 1, agentId: "mira", businessId: business, workKey: claim.key, effectId: claim.effectId,
    jobId: claim.jobId, reference: "receipt-legacy-1", operationId: binding.operationId, intentHash,
    accepted: true, settled: true, reversed: false, currency: "AUD", costCurrency: "USD",
    revenueNanos: 299_000_000_000, costNanos: 1_000_000_000, ownerCorrection: false, qualityDigest,
  };
  confirmBusinessEffect(claim, JSON.stringify(legacyReceipt), 1003);
  completeBusinessWork(claim, output, 1004);
  expect(businessWorkClaims(business)).toMatchObject([{ state: "completed", jobId: job.id }]);

  expect(recordBusinessWorkEvidenceReference("mira", claim.jobId)).toBeUndefined();
});

it("records only an identity-bound unverified reference for a fully matched receipt",async () => {
  const { binding } = await setup();
  const { claim, job } = completedLiveWork(binding);
  const scopeDigest = capabilityScopeDigest(scopeOf(job));
  const matchedReceipt = {
    version: 1, origin: "live", agentId: "mira", businessId: business, workKey: claim.key, effectId: claim.effectId,
    generation: claim.generation, jobId: claim.jobId, reference: "receipt-12", operationId: binding.operationId,
    reservationId: binding.reservationId, provider: binding.provider, account: binding.account, executorId: "mira",
    intentHash, scopeDigest, qualityDigest,
    accepted: true, settled: true, reversed: false, revenueNanos: 299_000_000_000, costNanos: 0,
  };
  confirmBusinessEffect(claim, JSON.stringify(matchedReceipt), 1003);
  completeBusinessWork(claim, output, 1004);

  const first = recordBusinessWorkEvidenceReference("mira", claim.jobId);
  expect(first).toMatchObject({ status: "unverified-evidence-reference", jobId: claim.jobId, workKey: claim.key,
    effectId: claim.effectId, generation: claim.generation, reference: "receipt-12", operationId: binding.operationId,
    reservationId: binding.reservationId, provider: binding.provider, account: binding.account, executorId: "mira",
    intentHash, scopeDigest, qualityDigest });
  // An identity reference must not carry payment, settlement, revenue, cost or qualification facts.
  for (const field of paymentFields) expect(first).not.toHaveProperty(field);

  // Duplicate-safe: re-recording the same confirmed work returns the same reference.
  expect(recordBusinessWorkEvidenceReference("mira", claim.jobId)).toEqual(first);
  const rows = operationStore(false, db => db.prepare("SELECT * FROM business_work_evidence_references").all());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: "unverified-evidence-reference", job_id: claim.jobId });
  expect(JSON.stringify(rows)).not.toContain("299000000000");
  const costs = operationStore(false, operations => withCommercialJobs("mira", (_, agent) =>
    readBusinessWorkProviderCosts(operations, agent, first!.outcomeId), true));
  expect(costs).toMatchObject({ status: "provider-subtotal", currency: "USD",
    providerSubtotal: { status: "unrecorded", totalNanos: null, knownConfirmedNanos: null } });
});
