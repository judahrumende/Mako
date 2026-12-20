import type Database from "better-sqlite3";

export const merchantVerificationMaxAge = 5 * 60_000;

export type ActivePayment = {
  reference: string;
  agent: string;
  amountCents: number;
  receivedAt: number;
  feeCents: number;
  rail: "bank" | "card";
};

export const activePaymentRelation = `
    SELECT r.reference,r.agent,r.amountCents,r.receivedAt,0 AS feeCents,'bank' AS rail
    FROM bank_receipts r
    WHERE substr(r.reference,1,5)<>'CARD-'
      AND NOT EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=r.reference)
      AND NOT EXISTS(SELECT 1 FROM bank_card_routes c WHERE c.reference=r.reference)
    UNION ALL
    SELECT a.reference,c.agent,a.grossCents,r.receivedAt,a.feeCents,'card' AS rail
    FROM bank_card_allocations a JOIN bank_card_routes c USING(reference)
    JOIN bank_receipts r ON r.reference=a.batchReference
    WHERE a.active=1 AND a.grossCents=c.amountCents AND a.verifiedAt>=@verifiedSince
      AND NOT EXISTS(SELECT 1 FROM bank_reversals v WHERE v.reference=r.reference)
      AND NOT EXISTS(SELECT 1 FROM bank_card_adjustments v WHERE v.reference=a.reference)
`;

export function activePaymentParameters(now: number) {
  return { verifiedSince: now - merchantVerificationMaxAge };
}

export function activePayments(db: Database.Database, now = Date.now(), filter: { agent?: string; reference?: string } = {},
  sql = (query: string) => query) {
  return db.prepare<[ReturnType<typeof activePaymentParameters> & { agent: string | null; reference: string | null }], ActivePayment>(sql(`
    SELECT * FROM (${activePaymentRelation})
    WHERE (@agent IS NULL OR agent=@agent) AND (@reference IS NULL OR reference=@reference)
    ORDER BY receivedAt,reference
  `)).all({ ...activePaymentParameters(now), agent: filter.agent ?? null, reference: filter.reference ?? null });
}

export function exactPayment(payments: Iterable<ActivePayment>, terms: {
  reference: string; agent: string; amountCents: number; rail?: ActivePayment["rail"];
}) {
  for (const payment of payments) {
    if (payment.reference === terms.reference && payment.agent === terms.agent &&
        payment.amountCents === terms.amountCents && (!terms.rail || payment.rail === terms.rail)) return payment;
  }
  return undefined;
}

// Shared interpretation for locally confirmed payments. Callers supply the
// order's exact terms and the same time-scoped finance observations.
export function paymentEvidence(payments: Iterable<ActivePayment> | null | undefined,
  reversed: ReadonlySet<string> | null | undefined,
  terms: Parameters<typeof exactPayment>[1]) {
  if (reversed?.has(terms.reference)) return { state: "reversed" as const, active: false, reversed: true };
  if (!payments || !reversed) return { state: "unresolved" as const, active: false, reversed: false };
  const active = !!exactPayment(payments, terms);
  return { state: active ? "active" as const : "missing" as const, active, reversed: false };
}
