import { seedPaymentReference } from "./helpers/business-work-payment-reference.js";
import { operationStore } from "../commerce/commercial-store.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { withSales } from "../sales-store.js";
import { readBusinessWorkPaymentEvidence } from "../commerce/business-work-payment-evidence.js";
import type { BusinessWorkEvidenceReference } from "../commerce/business-work-evidence-binding.js";

let home:string;
const now=Date.now();
const reference="receipt-12";
const operationId="pi_fixture";
const account="acct_fixture";
const provider="stripe";
const evidenceReference:BusinessWorkEvidenceReference={version:1,status:"unverified-evidence-reference",outcomeId:"effect-1:1",
  effectId:"effect-1",generation:1,jobId:"job-1",workKey:"work-1",businessId:"store-1",reference,operationId,
  reservationId:null,provider,account,executorId:"mira",intentHash:"a".repeat(64),scopeDigest:"b".repeat(64),
  qualityDigest:"c".repeat(64),evidenceDigest:"d".repeat(64)};
const operation={type:"customer-payment-settlement" as const,operationId,provider,account};
const binding={reference,business:"Store",experimentId:1,seller:{abn:"51824753556"},amountCents:4900,currency:"AUD",acceptedAt:now-10_000};
const bindingJson=JSON.stringify(binding);
const bindingHash=createHash("sha256").update(bindingJson).digest("hex");

beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"business-work-payment-evidence-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  seedPaymentReference(evidenceReference, bindingHash);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

function seed(state:"settled"|"reversed"|"refunded"|"disputed"|"held"="settled",mode="live",conflict=false){
  withSales(db=>{
    db.exec("DROP TABLE IF EXISTS customer_checkout_observations; DROP TABLE IF EXISTS customer_checkouts;");
    db.exec(`CREATE TABLE customer_checkouts(reference TEXT PRIMARY KEY,binding TEXT NOT NULL,bindingHash TEXT NOT NULL,
      provider TEXT NOT NULL,mode TEXT NOT NULL,sellerAccount TEXT NOT NULL,state TEXT NOT NULL,hostedUrl TEXT,sessionId TEXT,
      paymentId TEXT,verifiedAt INTEGER,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,balanceId TEXT);
      CREATE TABLE customer_checkout_observations(id INTEGER PRIMARY KEY,reference TEXT NOT NULL,at INTEGER NOT NULL,
        state TEXT NOT NULL,evidence TEXT NOT NULL);`);
    db.prepare("INSERT INTO customer_checkouts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(reference,bindingJson,bindingHash,
      provider,mode,account,state,"https://checkout.example.invalid", "cs_fixture",operationId,now-100,now-20_000,now+100_000,"balance-1");
    db.prepare("INSERT INTO customer_checkout_observations(reference,at,state,evidence) VALUES(?,?,?,?)").run(reference,now-50,state,
      JSON.stringify({requestStartedAt:now-60,sessionId:"cs_fixture",balanceId:"balance-1",paymentId:operationId,payment:{chargeId:"ch_fixture",paidAt:now-100,
        refundedCents:state==="refunded"?700:0,feeCents:100,settlementAvailable:true}}));
    if(conflict){
      db.exec("CREATE TABLE customer_adapter_conflicts(id TEXT PRIMARY KEY,reference TEXT NOT NULL,reason TEXT NOT NULL,observedAt INTEGER NOT NULL,mode TEXT NOT NULL);");
      db.prepare("INSERT INTO customer_adapter_conflicts VALUES('conflict-1',?,?,?,'live')").run(reference,
        "Conflicting payment identity or revision.",now-10);
    }
  });
}

describe("readBusinessWorkPaymentEvidence",()=>{
  it("returns the exact live customer ledger state through the stored checkout binding",()=>{
    seed();
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toMatchObject({status:"ledger-record",state:"settled",
      operationId,provider,account,payment:{reference,provider,paymentId:operationId,state:"settled"}});
  });

  it.each(["reversed","refunded","disputed"] as const)("keeps %s distinct in the read-only ledger evidence",state=>{
    seed(state);
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toMatchObject({status:"ledger-record",state,
      payment:{state}});
  });

  it("rejects an operation ID that is not explicitly bound to the checkout payment ID",()=>{
    seed();
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,{...operation,operationId:"operation-12"})).toEqual({status:"rejected",reason:"mismatch"});
  });

  it("rejects provider and account mismatches",()=>{
    seed();
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,{...operation,provider:"paypal"})).toEqual({status:"rejected",reason:"mismatch"});
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,{...operation,account:"acct_other"})).toEqual({status:"rejected",reason:"mismatch"});
  });

  it("rejects test and partial checkouts",()=>{
    seed("settled","test");
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"test"});
    seed("held");
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"partial"});
  });

  it("rejects unavailable checkout records",()=>{
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"inaccessible"});
  });

  it("rejects payment identities that the ledger marks ambiguous",()=>{
    seed("settled","live",true);
    expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"ambiguous"});
  });
});

it.each(["businessId","workKey","generation","effectId","jobId","executorId","scopeDigest","intentHash","reservationId"] as const)(
  "rejects a checkout bound to another %s", field=>{
    seed();
    expect(readBusinessWorkPaymentEvidence(now,{...evidenceReference,[field]:field==="generation"?2:"other"},operation))
      .toEqual({status:"rejected",reason:"mismatch"});
  });

it("does not infer ownership from a legacy checkout or matching seller name",()=>{
  seed();
  const legacy=JSON.stringify({...binding,business:evidenceReference.businessId});
  withSales(db=>db.prepare("UPDATE customer_checkouts SET binding=?, bindingHash=?")
    .run(legacy,createHash("sha256").update(legacy).digest("hex")));
  expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"mismatch"});
});

it("rejects stale checkout verification and a later reversal even with a settled ledger observation",()=>{
  seed();
  expect(readBusinessWorkPaymentEvidence(now+600_000,evidenceReference,operation)).toEqual({status:"rejected",reason:"partial"});
  withSales(db=>db.prepare("UPDATE customer_checkouts SET state='reversed'").run());
  expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"partial"});
});

it("rejects a modified order binding even when the operation still matches",()=>{
  seed();
  withSales(db=>db.prepare("UPDATE customer_checkouts SET bindingHash=?").run("0".repeat(64)));
  expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"mismatch"});
});

it("rejects matching receipt and operation claims for the wrong checkout account",()=>{
  seed();
  const account="acct_unrelated";
  expect(readBusinessWorkPaymentEvidence(now,{...evidenceReference,account},{...operation,account}))
    .toEqual({status:"rejected",reason:"mismatch"});
});

it("rejects a matching checkout without a stored work reference",()=>{
  seed();
  expect(readBusinessWorkPaymentEvidence(now,{...evidenceReference,outcomeId:"unknown:1"},operation))
    .toEqual({status:"rejected",reason:"inaccessible"});
});

it("does not rewrite checkout metadata when reading a verified payment",()=>{
  seed();
  const snapshot=()=>withSales(db=>db.prepare("SELECT binding,bindingHash FROM customer_checkouts").get());
  expect(snapshot()).toEqual({binding:bindingJson,bindingHash});
  expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation).status).toBe("ledger-record");
  expect(snapshot()).toEqual({binding:bindingJson,bindingHash});
});

it("rejects a stored reference reassigned to a different Business after the intent was pinned",()=>{
  seed();
  const changed={...evidenceReference,businessId:"another-store"};
  operationStore(true,db=>db.prepare("UPDATE business_work_evidence_references SET business_id=?").run(changed.businessId));
  expect(readBusinessWorkPaymentEvidence(now,changed,operation)).toEqual({status:"rejected",reason:"mismatch"});
});

it("cannot attach a checkout retrospectively to work without a payment link",()=>{
  seed();
  operationStore(true,db=>db.exec("DELETE FROM business_work_payment_links"));
  expect(readBusinessWorkPaymentEvidence(now,evidenceReference,operation)).toEqual({status:"rejected",reason:"mismatch"});
});

describe("processing fees on the exact settled checkout", () => {
  const read = () => readBusinessWorkPaymentEvidence(now, evidenceReference, operation);
  it.each([0, 100, null])("distinguishes a reported fee of %s from unavailable evidence", fee => {
    seed();
    withSales(db => db.prepare("UPDATE customer_checkout_observations SET evidence=json_set(evidence,'$.payment.feeCents',?)").run(fee));
    expect(read()).toMatchObject({ status: "ledger-record", processingFee: fee === null
      ? { status: "unknown" } : { status: "reported", currency: "AUD", cents: fee } });
  });

  it.each(["balanceId", "sessionId", "paymentId"])("rejects a later observation for another %s", field => {
    seed();
    withSales(db => db.prepare(`INSERT INTO customer_checkout_observations(reference,at,state,evidence)
      SELECT reference,?,'settled',json_set(evidence,?,'other') FROM customer_checkout_observations`)
      .run(now, "$." + field));
    expect(read()).toEqual({ status: "rejected", reason: "mismatch" });
  });

  it("ignores a superseded response and withholds the settled fee after a reversal", () => {
    seed();
    withSales(db => db.prepare(`INSERT INTO customer_checkout_observations(reference,at,state,evidence)
      SELECT reference,?,'settled',json_set(evidence,'$.superseded',json('true'),'$.payment.feeCents',999)
      FROM customer_checkout_observations`).run(now));
    expect(read()).toMatchObject({ processingFee: { status: "reported", cents: 100 } });
    seed("reversed");
    expect(read()).toMatchObject({ state: "reversed", processingFee: { status: "unknown" } });
  });

  it.each([-1, 0.5, "100"])("rejects malformed fee %s", fee => {
    seed();
    withSales(db => db.prepare("UPDATE customer_checkout_observations SET evidence=json_set(evidence,'$.payment.feeCents',?)").run(fee));
    expect(read()).toEqual({ status: "rejected", reason: "partial" });
  });
});
