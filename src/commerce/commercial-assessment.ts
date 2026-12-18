import { readFinanceDatabase } from "../manual-finance.js";
import { financeReadSchema } from "../finance-read-schema.js";
import { growthAccountingReads } from "../growth-accounting.js";
import { readSales, type SalesAcceptance, type Message } from "../sales-store.js";
import { requireCurrentAgreement } from "../sales-agreement.js";
import { verifiedCommercialDelivery } from "../order-operations.js";
import { verifiedSentCommercialDelivery } from "../sales-orders.js";
import { financePosition } from "../finance-position.js";
import { readSignedCommercialEvidence } from "./signed-commercial-evidence.js";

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

// The normal service follows recorded provenance across the sales, finance and
// report stores. A quote, payment or delivery alone cannot establish a sale.
// Complete operating days need independent continuous evidence. The current
// runtime does not retain that evidence, so the day gate remains closed.
type EvidenceReader = (now: number) => { sales: Sale[]; days: Day[]; recordedAcceptedOrders: number };

function readRecordedEvidence(now: number) {
  let signed: ReturnType<typeof readSignedCommercialEvidence> = null;
  const accepted = readFinanceDatabase(db => {
    signed = readSignedCommercialEvidence(db, now);
    const schema = financeReadSchema(db);
    return growthAccountingReads(db, schema.sql, schema.paymentEvidenceAvailable).accepted(now);
  }) ?? [];
  const byReference = new Map(accepted.map(row => [row.reference, row]));
  const result: Sale[] = [];
  if (accepted.length && !process.env.ARCHIPELAGO_FIXTURE_URL) readSales(db => {
    const required = ["demand_organizations", "sales_reply_threads", "sales_response_permissions"];
    if (required.some(name => !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))) return;
    const orders = db.prepare<[number], SalesAcceptance & { email: string; organizationId: string; organizationEvidence: string }>(`
      SELECT o.*, l.email, g.organizationId, g.evidence AS organizationEvidence
      FROM sales_orders o JOIN sales_leads l ON l.id=o.leadId
      JOIN demand_organizations g ON g.leadId=o.leadId
      WHERE o.issuedAt IS NOT NULL AND o.issuedAt<=? AND o.currency='AUD'
    `).all(now);
    for (const order of orders) {
      if (!order.email || !order.organizationId?.trim() || !order.organizationEvidence?.trim() ||
          !order.quoteId || !order.inputFingerprint || !order.agreementText) continue;
      try {
        requireCurrentAgreement(db, order);
        const delivery = db.prepare<[string, number, string], Message>(`
          SELECT m.* FROM sales_messages m
          JOIN sales_response_permissions p ON p.messageId=m.id AND p.sender=m.account
          WHERE m.orderId=? AND m.kind='delivery' AND m.state='sent'
            AND m.providerId IS NOT NULL AND m.account IS NOT NULL AND m.threadId IS NOT NULL
            AND m.sentAt<=? AND p.purpose='delivery' AND p.recipient=?
        `).get(order.orderId, now, order.email);
        if (!delivery || !delivery.sentAt || !verifiedSentCommercialDelivery(order, order.email, delivery)) continue;
        const buyerAcceptance = db.prepare<[string, string, string, number, number, string, string], { id: string }>(`
          SELECT r.id FROM sales_replies r JOIN sales_reply_threads t ON t.replyId=r.id
          WHERE r.leadId=? AND lower(r."from")=? AND t.account=? AND r.receivedAt>=? AND r.receivedAt<=?
            AND r.text=? AND t.threadId=?
        `)
          .get(order.leadId, order.email.toLowerCase(), delivery.account!, delivery.sentAt, now,
            delivery.threadId!, `I accept delivery ${order.orderId}`);
        if (!buyerAcceptance) continue;
        const invoice = verifiedCommercialDelivery(order.orderId, order.email, order.inputFingerprint);
        const payment = invoice && byReference.get(invoice);
        if (!payment || payment.customerId !== order.organizationId.toLowerCase() || payment.acceptedAt > now ||
            order.acceptedAt > delivery.sentAt || payment.acceptedAt > delivery.sentAt) continue;
        const position = financePosition();
        const contribution = "results" in position ? position.results.orders.find(row => row.reference === invoice)?.contributionCents ?? null : null;
        result.push({ reference: invoice, organization: order.organizationId, at: delivery.sentAt,
          source: "live", independence: order.organizationEvidence, agreement: order.quoteId,
          settlement: invoice, delivery: delivery.providerId!, acceptance: buyerAcceptance.id,
          reversed: false, contributionCents: contribution });
      } catch { /* Missing or conflicting provenance cannot establish a live sale. */ }
    }
  });
  const attested = signed as ReturnType<typeof readSignedCommercialEvidence>;
  const matches = (a: Sale, b: Sale) => (["reference", "organization", "at", "source", "independence", "agreement",
    "settlement", "delivery", "acceptance", "reversed", "contributionCents"] as const).every(key => a[key] === b[key]);
  return { sales: attested ? result.filter(row => attested.sales.some(proof => matches(row, proof))) : [],
    days: attested?.days ?? [], recordedAcceptedOrders: accepted.length };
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
