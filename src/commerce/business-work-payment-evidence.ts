import { readSales } from "../sales-store.js";
import { businessWorkPaymentIntentHash } from "./business-work-payment-link.js";
import { createHash } from "node:crypto";
import { customerCheckout, customerVerificationMaxAge } from "./customer-checkout.js";
import { readCustomerPaymentLedger, type CustomerPayment } from "./customer-payment-ledger.js";
import { isDeepStrictEqual } from "node:util";
import { operationStore } from "./commercial-store.js";
import { readStoredBusinessWorkReference, type BusinessWorkEvidenceReference } from "./business-work-evidence-binding.js";

export type BusinessWorkPaymentOperation = {
  type: "customer-payment-settlement";
  operationId: string;
  provider: string;
  account: string;
};

type ProcessingFee = { status: "unknown" } | { status: "reported"; currency: "AUD" | "USD"; cents: number };

export type BusinessWorkPaymentEvidence =
  | { status: "ledger-record"; state: "settled" | "reversed" | "refunded" | "disputed"; operationId: string;
      provider: string; account: string; payment: CustomerPayment; processingFee: ProcessingFee }
  | { status: "rejected"; reason: "mismatch" | "ambiguous" | "test" | "partial" | "inaccessible" };

const reject=(reason:Extract<BusinessWorkPaymentEvidence,{status:"rejected"}>["reason"]):BusinessWorkPaymentEvidence=>({status:"rejected",reason});

export function readBusinessWorkPaymentEvidence(
  now:number,
  reference:BusinessWorkEvidenceReference,
  operation:BusinessWorkPaymentOperation,
):BusinessWorkPaymentEvidence {
  if(!Number.isSafeInteger(now) || now<=0 || operation.type!=="customer-payment-settlement" || operation.operationId!==reference.operationId ||
    operation.provider!==reference.provider || operation.account!==reference.account)return reject("mismatch");

  let checkout:ReturnType<typeof customerCheckout>;
  let ledger:ReturnType<typeof readCustomerPaymentLedger>;
  try {
    const {saved,link}=operationStore(false,db=>db.transaction(()=>({
      saved:readStoredBusinessWorkReference(db,reference.outcomeId),
      link:db.prepare<[string,string,string,string],{paymentIntentHash:string}>(
        "SELECT paymentIntentHash FROM business_work_payment_links WHERE effectId=? AND provider=? AND account=? AND paymentId=?")
        .get(reference.effectId,operation.provider,operation.account,operation.operationId),
    }))());
    if(!saved)return reject("inaccessible");
    if(!isDeepStrictEqual(saved,reference))return reject("mismatch");
    checkout=customerCheckout(reference.reference);
    if(!checkout)return reject("inaccessible");
    if(checkout.mode==="test")return reject("test");
    if(checkout.mode!=="live" || checkout.reference!==reference.reference || checkout.provider!==operation.provider ||
      checkout.sellerAccount!==operation.account || !checkout.paymentId || checkout.paymentId!==operation.operationId)
      return reject("mismatch");
    if(checkout.binding.reference!==reference.reference ||
      createHash("sha256").update(JSON.stringify(checkout.binding)).digest("hex")!==checkout.bindingHash)
      return reject("mismatch");
    if(!link || businessWorkPaymentIntentHash(saved,checkout.bindingHash)!==link.paymentIntentHash)return reject("mismatch");
    // A reference-filtered lookup misses duplicate payment identities on other orders.
    ledger=readCustomerPaymentLedger(now);
  } catch {
    return reject("inaccessible");
  }

  const records=ledger.payments.filter(payment=>payment.reference===reference.reference);
  if(records.length>1)return reject("ambiguous");
  if(records.length===0)return reject(ledger.review.some(item=>item.reference===reference.reference)?"partial":"inaccessible");

  const payment=records[0]!;
  const review=ledger.review.filter(item=>item.reference===reference.reference);
  if(payment.state==="held" || payment.state==="partial")return reject("partial");
  if(review.length && !(payment.state==="disputed" && review.length===1 &&
    review[0].reason==="Payment requires verification or release."))return reject("ambiguous");
  if(payment.provider!==operation.provider || payment.paymentId!==operation.operationId ||
    payment.business!==checkout.binding.business || payment.sellerAbn!==checkout.binding.seller.abn ||
    payment.currency!==checkout.binding.currency || payment.amountCents!==checkout.binding.amountCents)return reject("mismatch");
  if(payment.state==="test")return reject("test");
  if(payment.state==="settled" && (checkout.state!=="settled" || !checkout.balanceId ||
    !Number.isSafeInteger(checkout.verifiedAt) || checkout.verifiedAt===null || checkout.verifiedAt>now ||
    now-checkout.verifiedAt>customerVerificationMaxAge || payment.refundedCents!==0 ||
    payment.reversedCents!==0 || payment.netCents!==payment.amountCents))return reject("partial");
  if(payment.state!=="settled" && payment.state!=="reversed" && payment.state!=="refunded" && payment.state!=="disputed")
    return reject("partial");
  let processingFee: ProcessingFee = { status: "unknown" };
  if (payment.state === "settled" && checkout.provider === "stripe") {
    // The ledger can retain an earlier payment when a later observation has a different identity.
    // Only use the latest non-superseded verification of this exact Stripe balance transaction.
    try {
      const row = readSales(db => db.prepare<[string], { state: string; at: number; evidence: string }>(`
        SELECT state,at,evidence FROM customer_checkout_observations WHERE reference=?
          AND COALESCE(json_extract(evidence,'$.superseded'),0)=0 ORDER BY id DESC LIMIT 1
      `).get(reference.reference));
      if (!row || row.state !== "settled" || !Number.isSafeInteger(row.at) || row.at > now ||
          checkout.verifiedAt === null || row.at < checkout.verifiedAt) return reject("partial");
      const observation = JSON.parse(row.evidence);
      if (!checkout.sessionId || observation.sessionId !== checkout.sessionId ||
          observation.balanceId !== checkout.balanceId || observation.paymentId !== checkout.paymentId) return reject("mismatch");
      const detail = observation.payment;
      if (!detail || detail.settlementAvailable !== true || detail.refundedCents !== 0 ||
          detail.paidAt !== payment.paidAt || detail.feeCents !== payment.feeCents) return reject("partial");
      if (detail.feeCents != null) {
        if (!Number.isSafeInteger(detail.feeCents) || detail.feeCents < 0) return reject("partial");
        processingFee = { status: "reported", currency: payment.currency, cents: detail.feeCents };
      }
    } catch {
      return reject("inaccessible");
    }
  }
  return {status:"ledger-record",state:payment.state,operationId:operation.operationId,provider:operation.provider,
    account:operation.account,payment,processingFee};
}
