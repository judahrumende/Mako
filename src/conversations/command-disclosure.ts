import { ownerClock } from "../commerce/owner-clock.js";
import { projectOwnerProgress } from "../commerce/owner-progress.js";
import { readFinanceDatabase } from "../manual-finance.js";
import { parseCommandScope, verifyCommandScope } from "./command-scope.js";
import { readPortfolio } from "./command-portfolio.js";
import { readCommandFinance } from "./command-finance.js";
import { simulateOperatingFunds } from "./command-simulation.js";
import { operatingFunds } from "./command-funds.js";
import { chiefCommandReceipt, type CommandAnswer } from "./command-records.js";
import type { CommandAccess } from "./command-visibility.js";

export const commandEvidenceEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_EVIDENCE === "1";

type Row = CommandAnswer["rows"][number];
type Ref = CommandAnswer["sources"][number];
type Simulation = {
  assumptions?: { additionalOperatingCents?: number };
  alternatives?: { additionalCents: number; resultingCents: number }[];
};
const destinations: Record<string, string> = {
  budget: "/finance?tab=overview", payments: "/finance?tab=invoices", settlement: "/finance",
  portfolio: "/agents", pilot: "/finance?tab=growth", demand: "/jobs/sales",
  costs: "/finance?tab=growth", payouts: "/finance?tab=goals", usage: "/finance?tab=model-costs",
};

// Do not treat today's total as a correction. Only a reversal of a receipt counted
// in the original report changes that report. Later payouts belong to later answers.
function correctedPayout(row: Row, current: Row, reportedAt: number, now: number) {
  const launch = row.launch;
  if (typeof launch !== "number" || launch !== current.launch || !Number.isSafeInteger(row.recorded)) return;
  return readFinanceDatabase(db => {
    const state = projectOwnerProgress(db, launch, now);
    if (state.clock.paidCents !== current.recorded) throw Error("Payout evidence changed");
    const receipts = state.history.filter(item => item.at <= reportedAt && item.at >= launch)
      .map(({ id, at, cents, reversal }) => ({ id, at, cents, reversedAt: reversal ?? undefined }));
    if (ownerClock(launch, reportedAt, receipts).paidCents !== row.recorded) return;
    const recorded = ownerClock(launch, now, receipts).paidCents;
    if (recorded === row.recorded) return;
    const at = receipts.reduce((latest, item) => item.reversedAt && item.reversedAt <= now ?
      Math.max(latest, item.reversedAt) : latest, reportedAt);
    return { recorded, at };
  });
}

// Build a fresh allowlisted projection for one claim. Never return the request,
// source prose, a stored URL, sibling rows, account IDs or raw ledger records.
function projection(ref: Ref, row: Row) {
  const pilot = ref.kind === "policy" && ref.id === "pilot" && row.key === "pilotCeiling";
  if (!["current", "partial", "missing", "unavailable"].includes(ref.availability) &&
      !(pilot && ref.availability === "assumption")) return;
  if (ref.revision !== null && !/^[a-f0-9]{64}$/.test(ref.revision) &&
      !(ref.kind === "policy" && /^initial-pilot-\d{1,12}-aud-cents$/.test(ref.revision))) return;
  if (ref.observedAt !== null && !Number.isSafeInteger(ref.observedAt)) return;
  const claim: Record<string, unknown> = { key: row.key, currency: row.key === "providerCosts" ? "USD" : "AUD" };
  if (row.currency && row.currency !== claim.currency) return;
  for (const field of ["recorded", "calculated", "estimated"]) {
    if (!Object.hasOwn(row, field)) continue;
    if (row[field] !== null && (!Number.isSafeInteger(row[field]) || !ref.revision || !ref.observedAt)) return;
    claim[field] = row[field];
  }
  if (ref.kind === "portfolio" && row.calculated === null) claim.reason = "missing_trading_days";
  if (row.key === "providerCosts" && row.recorded === 0 && Number(row.costNanos) > 0) claim.subcent = true;
  if (typeof row.reason === "string" && /^(?:budget_not_configured|budget_unavailable|pre_launch|incomplete_settlement|missing_(?:budget|usage|costs|receipts|payments|settlement|payouts|launch)|insufficient_(?:demand|payout)_evidence)$/.test(row.reason)) {
    claim.reason = row.reason;
  }
  const revision = ref.kind === "portfolio" ? row.revision : ref.revision;
  if (revision !== null && typeof revision !== "string") return;
  if (ref.kind === "portfolio" && (!revision || !/^[a-f0-9]{64}$/.test(revision))) return;
  const source = { kind: ref.kind, revision, observedAt: ref.observedAt, availability: pilot ? "assumption" : ref.availability };
  return { claim, source };
}

export function commandDisclosure(id: string, sourceId: string, query: URLSearchParams, access?: CommandAccess) {
  if (!commandEvidenceEnabled() || query.size !== 3) return;
  const turn = chiefCommandReceipt(id, access);
  if (!("operationId" in turn) || turn.conversationId !== query.get("conversationId") ||
      turn.operationId !== query.get("operationId") || turn.version !== 1 || turn.requestId !== id) return;
  const selection = parseCommandScope(turn);
  const { scope } = selection;
  // Status-only records have no disclosable claim. Never widen a scoped
  // answer to a portfolio read, even when a stored row is inconsistent.
  if (scope.kind === "record" || scope.kind === "business" &&
      (scope.businessId === "workspace" || turn.operationType !== "portfolio" || sourceId !== "portfolio" ||
        query.get("row") !== scope.businessId)) return;
  verifyCommandScope(selection);
  const row = turn.rows.find(row => row.key === query.get("row") && row.source === sourceId);
  const ref = turn.sources.find(source => source.id === sourceId);
  if (!row || !ref || !Object.hasOwn(destinations, sourceId)) return;
  const now = Date.now();
  const simulation = turn.operationType === "simulation" && turn.kind === "simulation";
  const { assumptions, alternatives } = turn as Simulation;
  const option = simulation && typeof row.key === "string" && /^option-[0-9]+$/.test(row.key)
    ? alternatives?.[Number(row.key.slice(7))] : undefined;
  if (option && option.resultingCents !== row.calculated) return;
  const additional = option?.additionalCents ?? assumptions?.additionalOperatingCents ?? alternatives?.[0]?.additionalCents;
  let current: CommandAnswer | undefined;
  if (turn.operationType === "portfolio" && typeof row.key === "string" && row.key === row.businessId) {
    current = readPortfolio({ kind: "business", businessId: row.key }, now);
  } else if (simulation && additional && Number.isSafeInteger(additional)) {
    current = simulateOperatingFunds({ kind: "simulation", subject: "operating-funds", currency: "AUD",
      mode: "by", amountsCents: [additional] }, now);
  } else if (turn.operationType === "operating_funds") {
    current = operatingFunds(turn, now);
  } else if (turn.operationType === "finance") {
    current = readCommandFinance(turn.scope, now);
  }
  const key = option ? "seed" : row.key;
  const latestRow = current?.rows.find(item => item.key === key && item.source === sourceId);
  const latestRef = current?.sources.find(item => item.id === sourceId && item.kind === ref.kind);
  if (!latestRow || !latestRef || (!latestRef.revision && ref.revision)) return;
  const original = projection(ref, row);
  const latest = projection(latestRef, latestRow);
  if (!original || !latest) return;
  if (simulation && key === "seed" && typeof row.recorded === "number") {
    if (!additional || row.recorded + additional !== row.calculated) return;
    original.claim.additionalOperatingCents = additional;
    latest.claim.additionalOperatingCents = additional;
  }
  const correction = row.key === "ownerReceipts" ? correctedPayout(row, latestRow, turn.observedAt, now) : undefined;
  const changed = original.source.revision !== latest.source.revision;
  const freshness = correction ? "corrected" : changed ? "changed" :
    !ref.revision ? "unknown" : now - (ref.observedAt ?? turn.observedAt) > 60_000 ? "stale" : "current";
  return { ...original, href: destinations[sourceId], freshness, correction,
    latest: changed ? latest : undefined, checkedAt: now,
    recalculate: simulation && (freshness === "changed" || freshness === "stale") };
}
