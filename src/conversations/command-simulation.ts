import { createHash } from "node:crypto";
import { audCents, cents, readFinanceProjection } from "../manual-finance.js";

type SimulationRequest = {
  text: string; scope: { kind: string }; modelSelection?: unknown; workMode?: string; attachments?: unknown;
};
type SimulationOperation = {
  kind: string; subject: string; currency: string; amountsCents: readonly number[]; mode: string; referenceId?: string;
};

// The approved initial pilot has one lifetime ceiling (Command Centre, “Projection limits”).
// This checkout has no pilot ledger reader. Never infer remaining authority from the ceiling.
const initialPilotCeilingCents = 10_000;

function aud(value: number) {
  return "A$" + (value / 100).toLocaleString("en-AU", { minimumFractionDigits: value % 100 ? 2 : 0 });
}

function budgetSnapshot(observedAt: number) {
  return readFinanceProjection((_db, finance) => {
    const { budget, capital } = finance.cashCapital(undefined, observedAt);
    if (!budget.configured) return null;
    const purchaseReserved = budget.committedCents - budget.spentCents;
    const workerReserved = capital.workers.reduce((total, worker) => total +
      (worker.closedAt === null ? Math.max(0, worker.amountCents - worker.actualCents) : 0), 0);
    const review = capital.reconciled ? capital.review : null;
    const holds = review ? review.holdsCents + review.otherCommitmentsCents : null;
    const revision = createHash("sha256").update(JSON.stringify([budget, workerReserved, holds])).digest("hex");
    const detail = [
      `Approved purchases pending payment · ${aud(purchaseReserved)}`,
      `Worker commitments · ${aud(workerReserved)}`,
      `Other commitments and holds · ${holds === null ? "Unknown until costs are reconciled" : aud(holds)}`,
    ].join("\n");
    return { seedCents: cents(budget.seedCents, 0), reserveCents: cents(budget.reserveCents), revision, detail };
  });
}

export function operatingFundsSimulation(request: SimulationRequest, observedAt: number) {
  if (request.scope.kind !== "portfolio" ||
      request.modelSelection != null || (request.workMode !== undefined && request.workMode !== "text") ||
      (request.attachments !== undefined && (!Array.isArray(request.attachments) || request.attachments.length))) return undefined;
  const question = /^what (?:would happen )?if i gave you A\$(\d+(?:\.\d{1,2})?) more\??$/i.exec(request.text.trim());
  if (!question) return undefined;
  let additionalOperatingCents: number;
  try { additionalOperatingCents = audCents(question[1]); }
  catch { return undefined; }
  return simulateOperatingFunds({
    kind: "simulation", subject: "operating-funds", currency: "AUD", mode: "by", amountsCents: [additionalOperatingCents],
  }, observedAt);
}

/** For one authenticated portfolio operation. Referenced scenarios require their own frozen baseline. */
export function simulateOperatingFunds(operation: SimulationOperation, observedAt: number) {
  if (process.env.ARCHIPELAGO_COMMAND_CENTRE_SIMULATIONS !== "1" ||
      operation.kind !== "simulation" || operation.subject !== "operating-funds" || operation.currency !== "AUD" ||
      (operation.mode !== "by" && operation.mode !== "to") || operation.referenceId !== undefined ||
      !Array.isArray(operation.amountsCents) || operation.amountsCents.length !== 1) return undefined;
  let requestedCents: number;
  try { requestedCents = cents(operation.amountsCents[0]); }
  catch { return undefined; }
  let budget: ReturnType<typeof budgetSnapshot> | undefined;
  try {
    budget = budgetSnapshot(observedAt);
  } catch {
    // An unavailable store is different from a confirmed unconfigured budget.
    budget = undefined;
  }
  const unavailable = budget === undefined;
  const explanation = unavailable
    ? "I couldn't read the operating budget in Finance."
    : "No operating budget has been saved in Finance.";
  const seedCents = budget?.seedCents ?? null;
  const reserveCents = budget?.reserveCents ?? null;
  if (operation.mode === "to" && (seedCents === null || requestedCents <= seedCents)) return undefined;
  const additionalOperatingCents = operation.mode === "to" && seedCents !== null ? requestedCents - seedCents : requestedCents;
  const resultingCents = seedCents === null ? null : seedCents + additionalOperatingCents;
  const missing = budget ? {} : { reason: unavailable ? "budget_unavailable" : "budget_not_configured" };
  const amount = aud(additionalOperatingCents);
  const date = new Date(observedAt).toLocaleString("en-AU", {
    timeZone: "Australia/Perth", dateStyle: "medium", timeStyle: "short",
  });
  const recommendation = `I'd keep the ${amount} available for now. We don't have evidence that extra funding would increase sales.`;
  const limitations = [
    ...(!budget ? [explanation] : []),
    `Assumes ${amount} in additional operating funds from you. Existing permissions stay the same.`,
    "Assumes the initial pilot policy still applies. Its lifetime limit doesn't show how much is available to spend.",
  ];
  return {
    version: 1 as const, kind: "simulation" as const, state: "completed" as const, operationType: "simulation" as const,
    observedAt, currency: "AUD" as const, jobId: null, approvalId: null, next: [],
    assumptions: { additionalOperatingCents, preservePermissions: true, initialPilotCeilingCents },
    recommendation, limitations,
    coverage: { assessed: budget ? 2 : 1, missing: budget ? 1 : 2, total: 3 },
    sources: [
      budget && resultingCents !== null
        ? { id: "budget", kind: "finance", revision: budget.revision, observedAt, availability: "current",
          detail: `Recorded starting capital plus your assumed contribution\n${aud(budget.seedCents)} + ${amount} = ${aud(resultingCents)}\n${budget.detail}` }
        : { id: "budget", kind: "finance", revision: null, observedAt: null,
          availability: unavailable ? "unavailable" : "missing", detail: explanation },
      { id: "pilot", kind: "policy", revision: `initial-pilot-${initialPilotCeilingCents}-aud-cents`, observedAt, availability: "assumption",
        detail: `Assumption only. The initial pilot policy has a lifetime ceiling of ${aud(initialPilotCeilingCents)}. The current policy is unverified. Remaining spending authority is unknown.` },
      { id: "demand", kind: "cohort", revision: null, observedAt: null, availability: "missing",
        detail: "We can't attribute extra demand to funding or verify the associated costs, delivery capacity and payout timing." },
    ],
    rows: [
      { key: "seed", label: "Operating funds", recorded: seedCents, calculated: resultingCents, source: "budget", ...missing },
      { key: "reserve", label: "Protected reserve", recorded: reserveCents, calculated: reserveCents, source: "budget", ...missing },
      { key: "pilotCeiling", label: "Pilot ceiling (assumption)", recorded: initialPilotCeilingCents, calculated: initialPilotCeilingCents, source: "pilot" },
      { key: "additionalProfit", label: "Additional profit", calculated: null, reason: "insufficient_demand_evidence", source: "demand" },
      { key: "additionalOwnerPayout", label: "Additional Owner payout", calculated: null, reason: "insufficient_payout_evidence", source: "demand" },
    ],
    output: [
      recommendation, "Simulation · No changes made",
      seedCents === null || resultingCents === null ? "Operating funds · Unknown" : `Operating funds · ${aud(seedCents)} → ${aud(resultingCents)}`,
      reserveCents === null ? "Protected reserve · Unknown" : `Protected reserve · ${aud(reserveCents)} unchanged`,
      `Pilot ceiling · ${aud(initialPilotCeilingCents)} unchanged (assumption)`,
      "Additional profit · Unknown", "Additional Owner payout · Unknown", ...limitations, `Checked ${date} AWST.`,
    ].join("\n"),
  };
}
