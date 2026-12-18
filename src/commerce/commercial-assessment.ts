import { readFinanceDatabase } from "../manual-finance.js";
import { financeReadSchema } from "../finance-read-schema.js";
import { growthAccountingReads } from "../growth-accounting.js";

type Source = "live" | "fixture" | "recorded";
type Sale = {
  reference: string; organization: string; at: number; source: Source;
  independence: string; agreement: string; settlement: string; delivery: string; acceptance: string;
  reversed: boolean; contributionCents: number | null;
};
type Day = {
  at: number; source: Source; continuous: boolean; intervention: boolean;
  commitmentsMet: boolean; profitCents: number | null;
};
export type CommercialEvidence = { sales: Sale[]; days: Day[]; supervisedReady: boolean };
type Evidence = CommercialEvidence;
const day = 86_400_000;

export function assessCommercialEvidence(evidence: Evidence, now = Date.now()) {
  const sales = evidence.sales.filter(s => s.source === "live" && !s.reversed &&
    Number.isSafeInteger(s.at) && s.at > 0 && s.at <= now &&
    [s.reference, s.organization, s.independence, s.agreement, s.settlement, s.delivery, s.acceptance]
      .every(value => typeof value === "string" && value.trim().length > 0));
  const buyers = new Set(sales.map(s => s.organization)).size;
  // A day must be a complete UTC day with a unique, continuous observation.
  const end = Math.floor(now / day) * day;
  const days = new Map<number, Day | null>();
  for (const d of evidence.days) {
    if (!Number.isSafeInteger(d.at) || d.at % day !== 0 || d.at >= end) continue;
    days.set(d.at, days.has(d.at) ? null : d);
  }
  function period(count: number, profitable: boolean) {
    for (let i = 1; i <= count; i++) {
      const d = days.get(end - i * day);
      if (!d || d.source !== "live" || !d.continuous || d.intervention || !d.commitmentsMet ||
          (profitable && !Number.isSafeInteger(d.profitCents))) return false;
    }
    if (!profitable) return true;
    let sum = 0;
    for (let i = 1; i <= count; i++) sum += days.get(end - i * day)!.profitCents!;
    return Number.isSafeInteger(sum) && sum > 0;
  }
  const firstSale = buyers >= 1;
  const sevenDays = period(7, false);
  const thirtyProfitableDays = period(30, true);
  const threeBuyer = buyers >= 3;
  const tenBuyer = buyers >= 10;
  const repeatDemand = sales.some(a => sales.some(b => a.organization === b.organization &&
    a.reference !== b.reference && a.at < b.at));
  const contributionKnown = sales.length > 0 && sales.every(s => Number.isSafeInteger(s.contributionCents));
  const positiveContribution = contributionKnown && sales.reduce((n, s) => n + s.contributionCents!, 0) > 0;
  const blockers = {
    supervised: evidence.supervisedReady ? [] : ["Resolve current supervised selling readiness checks."],
    unattended: [...(!firstSale ? ["Verify the first independent Accepted sale."] : []),
      ...(!sevenDays ? ["Record seven consecutive complete days without Owner intervention or missed commitments."] : [])],
    expansion: [...(!threeBuyer ? ["Review Order contribution after three independent buyers."] : []),
      ...(!tenBuyer ? ["Review repeatability after ten independent buyers with repeat demand."] : []),
      ...(!repeatDemand ? ["Verify a subsequent Accepted sale from an independent buyer."] : []),
      ...(!positiveContribution ? ["Reconcile attributable costs and positive Order contribution."] : []),
      ...(!thirtyProfitableDays ? ["Verify thirty days of reconciled positive Profit."] : []),
      ...(!sevenDays ? ["Verify seven uninterrupted unattended days."] : [])],
  };
  return {
    decisions: {
      supervised: blockers.supervised.length ? "no-go" : "go",
      unattended: blockers.unattended.length || !evidence.supervisedReady ? "no-go" : "go",
      expansion: blockers.expansion.length || !evidence.supervisedReady ? "no-go" : "go",
    },
    reviews: { firstSale, sevenDays, thirtyProfitableDays, threeBuyer, tenBuyer, buyers, contributionKnown, repeatDemand },
    blockers, authority: "Assessment only. No production activation or spending authority.",
  };
}

// Existing acceptance records are useful leads for review. They lack independent
// provenance and continuous operating and period-profit evidence, so cannot
// establish live success on their own.
type EvidenceReader = (now: number) => { sales: Sale[]; days: Day[]; recordedAcceptedOrders: number };

// The adapter is supplied by trusted application code only. HTTP callers cannot
// supply evidence or select an adapter.
function readRecordedEvidence(now: number) {
  const recordedAcceptedOrders = readFinanceDatabase(db => {
    const schema = financeReadSchema(db);
    return growthAccountingReads(db, schema.sql, schema.paymentEvidenceAvailable).accepted(now).length;
  }) ?? 0;
  return { sales: [], days: [], recordedAcceptedOrders };
}

export function commercialAssessment(supervisedReady: boolean, now = Date.now(), read: EvidenceReader = readRecordedEvidence) {
  try {
    const evidence = read(now);
    const result = assessCommercialEvidence({ ...evidence, supervisedReady }, now);
    return { ...result, recordedAcceptedOrders: evidence.recordedAcceptedOrders,
      evidenceState: evidence.sales.length || evidence.days.length ? "provided" : "independent live evidence unavailable" };
  } catch {
    return { ...assessCommercialEvidence({ sales: [], days: [], supervisedReady: false }, now),
      recordedAcceptedOrders: null, evidenceState: "finance evidence unavailable" };
  }
}
