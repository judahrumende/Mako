import { afterEach,beforeEach,it,expect,vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFinancePayments, withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { serviceQuoteSchema, serviceQuote } from "../commerce/service-quotes.js";
import { selectServices,catalogueRevision } from "../commerce/service-mandate.js";
import { issueServiceOrder,serviceInvoice,serviceOrders,confirmServicePayment,reverseServicePayment,
  downloadServiceOrder,previewServiceOrder,fulfilServiceOrders,acceptServiceDelivery,resumeServiceOrder,
  beginServiceGeneration,finishServiceGenerationClaim,paidResult } from "../commerce/service-orders.js";

import * as mandate from "../commerce/commercial-mandate.js";
const state={enabled:true};
let home:string;
const request={serviceId:"csv-cleanup",experimentId:2,leadId:"buyer",replyId:"reply",approved:true,
  inputApproved:true,input:"city,total\nPerth,10\nPerth,10\nSydney,5"};
const settle=(reference:string)=>({reference,statementId:"stmt-1",amountAud:"49.00",approved:true,
  date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});

beforeEach(()=>{
  state.enabled=true;
  vi.spyOn(mandate,"commercialEnabled").mockImplementation(()=>state.enabled);
  home=mkdtempSync(join(tmpdir(),"service-order-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  selectServices([request.serviceId],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  withSales(db=>{
    demandStore(db);
    serviceQuoteSchema(db);
    const now=Date.now(), expires=now+60000;
    const quote=serviceQuote(request.serviceId,expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,?)").run(now-10000,request.serviceId);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind) VALUES ('sent','buyer','quote',?,'sent',?,?,'quote')").run(quote.body,now-7000,now-6000);
    db.prepare("INSERT INTO service_quotes(messageId,experimentId,serviceId,priceCents,expiresAt) VALUES ('sent',2,?,?,?)").run(request.serviceId,quote.priceCents,expires);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid','I accept csv-cleanup AUD $49.00',?)").run(now-5000);
  });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

it("replays one invoice, fulfils only exact bank payment, distinguishes preview and blocks reversal",()=>{
  const invoice=issueServiceOrder(request),{reference,token}=invoice;
  expect(invoice.invoice).toContain("AUD $49.00");
  expect(serviceInvoice(reference)).toEqual(invoice);
  expect(issueServiceOrder(request)).toEqual(invoice);
  expect(()=>issueServiceOrder({...request,input:"city\nMelbourne"})).toThrow();
  expect(()=>downloadServiceOrder(token)).toThrow();
  expect(fulfilServiceOrders()).toBe(0);
  const bank=settle(reference);
  expect(()=>confirmServicePayment({...bank,approved:false})).toThrow();
  expect(()=>confirmServicePayment({...bank,amountAud:"48.99"})).toThrow();
  expect(confirmServicePayment(bank)).toMatchObject({paid:true,ready:false});
  expect(confirmServicePayment(bank)).toMatchObject({paid:true,ready:false});
  expect(()=>previewServiceOrder(token)).toThrow();
  state.enabled=false;
  expect(fulfilServiceOrders()).toBe(0);
  state.enabled=true;
  vi.spyOn(mandate,"commercialEnabled").mockImplementation(()=>state.enabled);
  expect(fulfilServiceOrders()).toBe(1);
  expect(fulfilServiceOrders()).toBe(0);
  expect(()=>downloadServiceOrder(token.slice(0,-1)+(token.endsWith("z")?"a":"z"))).toThrow();
  const file=previewServiceOrder(token);
  expect(file.content.match(/Perth/g)).toHaveLength(1);
  expect(serviceOrders()[0].downloadedAt).toBeNull();
  const first=downloadServiceOrder(token);
  expect(first.file).toEqual(file);
  expect(serviceOrders()[0].downloadedAt).toBeNull();
  first.complete();
  const stamp=serviceOrders()[0].downloadedAt;
  expect(stamp).toBeGreaterThan(0);
  const retry=downloadServiceOrder(token);
  expect(retry.file).toEqual(file);
  retry.complete();
  expect(serviceOrders()[0].downloadedAt).toBe(stamp);
  expect(JSON.stringify(serviceOrders())).not.toContain("Perth");
  expect(reverseServicePayment({reference,approved:true,reason:"Fixture reversal"})).toMatchObject({paid:false,reversed:true,ready:false});
  expect(()=>downloadServiceOrder(token)).toThrow();
  expect(()=>previewServiceOrder(token)).toThrow();
  expect(()=>confirmServicePayment(bank)).toThrow();
});

it("records one stable funded generation Job and verified attempt for an idempotent service order",()=>{
  const order=issueServiceOrder(request);
  expect(confirmServicePayment(settle(order.reference))).toMatchObject({paid:true,ready:false});
  expect(fulfilServiceOrders()).toBe(1);

  const generated=serviceOrders()[0].generation;
  expect(generated).toMatchObject({
    jobId:expect.any(String),state:"verified",contractHash:expect.any(String),intentHash:expect.any(String),
    acceptedInputHash:expect.any(String),artifactChecksum:expect.any(String),attemptCount:1,
    attempts:[{id:expect.any(String),number:1,state:"verified",contractHash:expect.any(String),
      acceptedInputHash:expect.any(String),artifactChecksum:expect.any(String)}],
  });
  expect(generated?.contract).toMatchObject({serviceId:"csv-cleanup",scope:expect.any(String),
    output:{schema:"service-delivery-v1",requiredFields:["filename","mime","content"],verifiedBy:"verifyService"},
    deadline:null,limits:{acceptedPriceCents:4900,maxDeliverables:1,maxInputBytes:65536,maxOutputBytes:262144,
      providerSpendReservedCents:0},executor:{kind:"local-service-catalog",serviceId:"csv-cleanup"}});
  expect(generated?.attempts[0].approval).toMatchObject({serviceApproved:true,commercialEnabled:true,
    serviceDecisionVersion:expect.any(Number),commercialRevision:null,providerDispatch:"none",providerSpendReservedCents:0});
  const jobId=generated!.jobId;
  const artifactChecksum=generated!.artifactChecksum;
  const invoice=serviceInvoice(order.reference);

  expect(issueServiceOrder(request)).toEqual(invoice);
  expect(fulfilServiceOrders()).toBe(0);
  expect(serviceOrders()[0].generation).toMatchObject({jobId,state:"verified",attemptCount:1,artifactChecksum,
    attempts:[{number:1,state:"verified",artifactChecksum}]});
});

it("rejects changed scope for the same deterministic Job without changing the accepted order or artifact",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  expect(fulfilServiceOrders()).toBe(1);
  const before=serviceOrders()[0],invoice=serviceInvoice(order.reference),artifact=previewServiceOrder(order.token);
  expect(()=>paidResult(order.reference,(db,row)=>beginServiceGeneration(db,{...row,scope:row.scope+" Add data enrichment."})))
    .toThrow("Service generation contract lineage changed.");
  expect(serviceOrders()).toEqual([before]);
  expect(serviceInvoice(order.reference)).toEqual(invoice);
  expect(previewServiceOrder(order.token)).toEqual(artifact);
});

it("adds lineage when an older paid order first enters the generation path",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  withSales(db=>db.exec("ALTER TABLE service_orders DROP COLUMN generationJobId"));
  expect(serviceOrders()[0].generation).toBeUndefined();

  expect(fulfilServiceOrders()).toBe(1);
  expect(serviceOrders()[0].generation).toMatchObject({jobId:expect.any(String),state:"verified",attemptCount:1,
    contractHash:expect.any(String),acceptedInputHash:expect.any(String),artifactChecksum:expect.any(String)});
});

it("records hostile accepted-input drift as a failed attempt without publishing an artifact",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  withSales(db=>db.prepare("UPDATE service_orders SET input='city,count\\nPerth,not-a-number' WHERE reference=?").run(order.reference));

  expect(fulfilServiceOrders()).toBe(0);
  expect(serviceOrders()[0]).toMatchObject({review:true,ready:false,generation:{state:"needs_review",attemptCount:1,
    acceptedInputHash:expect.any(String),artifactChecksum:null,
    attempts:[{number:1,state:"failed",failureCode:"input_mismatch",artifactChecksum:null,
      acceptedInputHash:expect.any(String),observedInputHash:expect.any(String)}]}});
  const generation=serviceOrders()[0].generation!;
  expect(generation.attempts[0].observedInputHash).not.toBe(generation.attempts[0].acceptedInputHash);
  expect(()=>downloadServiceOrder(order.token)).toThrow();
});

it("reuses the order Job when an Owner revalidates the unchanged accepted output",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  expect(fulfilServiceOrders()).toBe(1);
  const first=serviceOrders()[0].generation!;
  withSales(db=>db.prepare("UPDATE service_orders SET review=1 WHERE reference=?").run(order.reference));

  expect(resumeServiceOrder(order.reference,true,"Owner rechecked the original accepted input and output")).toBeUndefined();
  const retried=serviceOrders()[0].generation!;
  expect(retried.jobId).toBe(first.jobId);
  expect(retried).toMatchObject({state:"verified",attemptCount:2,contractHash:first.contractHash,
    acceptedInputHash:first.acceptedInputHash,artifactChecksum:first.artifactChecksum,
    attempts:[{number:1,state:"verified"},{number:2,state:"verified",contractHash:first.contractHash,
      acceptedInputHash:first.acceptedInputHash,artifactChecksum:first.artifactChecksum}]});
  expect(withSales(db=>db.prepare<[string],{generationJobId:string;generationAttemptId:string}>(
    "SELECT generationJobId,generationAttemptId FROM service_repairs WHERE reference=? ORDER BY id DESC LIMIT 1").get(order.reference)))
    .toEqual({generationJobId:first.jobId,generationAttemptId:retried.attempts[1].id});
  expect(previewServiceOrder(order.token).content).toContain("Perth");
});

it("recovers an expired durable claim with a new monotonic attempt on the same order Job",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  const firstClaim=paidResult(order.reference,(db,row)=>beginServiceGeneration(db,row));
  expect(firstClaim).toMatchObject({status:"claimed",jobId:expect.any(String),number:1});
  withSales(db=>db.prepare("UPDATE service_generation_jobs SET leaseUntil=0 WHERE jobId=?").run(firstClaim.jobId));

  const secondClaim=paidResult(order.reference,(db,row)=>beginServiceGeneration(db,row));
  expect(secondClaim).toMatchObject({status:"claimed",jobId:firstClaim.jobId,number:2});
  expect(()=>paidResult(order.reference,db=>finishServiceGenerationClaim(db,firstClaim,"verified","stale-output-hash",null)))
    .toThrow("Service generation claim lost.");
  expect(serviceOrders()[0]).toMatchObject({ready:false,generation:{state:"running",attemptCount:2}});
  withSales(db=>db.prepare("UPDATE service_generation_jobs SET leaseUntil=0 WHERE jobId=?").run(secondClaim.jobId));

  expect(fulfilServiceOrders()).toBe(1);
  expect(serviceOrders()[0].generation).toMatchObject({jobId:firstClaim.jobId,state:"verified",attemptCount:3,
    attempts:[{number:1,state:"abandoned",failureCode:"claim_expired"},
      {number:2,state:"abandoned",failureCode:"claim_expired"},
      {number:3,state:"verified",artifactChecksum:expect.any(String)}]});
});

it("holds an existing order without an accepted-contract pin after schema upgrade",()=>{
  const {reference,token}=issueServiceOrder(request);
  const bank=settle(reference);
  expect(confirmServicePayment(bank)).toMatchObject({paid:true,ready:false});
  expect(fulfilServiceOrders()).toBe(1);
  const paymentsBefore=readFinancePayments(finance=>finance.orderPayments("chief-of-staff")
    .filter(payment=>payment.reference===reference));
  expect(paymentsBefore).toHaveLength(1);

  // Model a pre-upgrade service_orders row. The next write migrates it by
  // adding a NULL contractHash, which cannot prove the accepted contract.
  withSales(db=>db.exec("ALTER TABLE service_orders DROP COLUMN contractHash"));
  expect(()=>issueServiceOrder(request)).toThrow("Accepted service contract changed or is unavailable.");
  expect(()=>previewServiceOrder(token)).toThrow("Accepted service contract changed or is unavailable.");
  expect(serviceOrders()).toMatchObject([{reference,paid:true,ready:true,downloadAttempts:0,transmittedAt:null}]);
  expect(readFinancePayments(finance=>finance.orderPayments("chief-of-staff")
    .filter(payment=>payment.reference===reference))).toEqual(paymentsBefore);
});

it("withholds completion and retry access when settlement reverses during transmission",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  const transfer=downloadServiceOrder(token);
  reverseServicePayment({reference,approved:true,reason:"Fixture reversal during download"});
  expect(()=>transfer.complete()).toThrow("Active service payment required.");
  expect(()=>downloadServiceOrder(token)).toThrow("Active service payment required.");
  expect(serviceOrders()[0]).toMatchObject({downloadAttempts:1,downloadedAt:null,accepted:false,reversed:true});
});

it("blocks buyer release when a cleared fixture settlement reverses before transmission",()=>{
  const {reference,token}=issueServiceOrder(request);
  const bank=settle(reference);
  expect(confirmServicePayment(bank)).toMatchObject({paid:true,ready:false});
  expect(serviceOrders()[0]).toMatchObject({transmittedAt:null,downloadAttempts:0,accepted:false,reversed:false});
  expect(reverseServicePayment({reference,approved:true,reason:"Fixture reversal before buyer release"}))
    .toMatchObject({paid:false,ready:false,reversed:true});
  expect(serviceOrders()[0]).toMatchObject({transmittedAt:null,downloadAttempts:0,accepted:false,reversed:true});
  expect(()=>previewServiceOrder(token)).toThrow();
  expect(()=>downloadServiceOrder(token)).toThrow();
  expect(()=>confirmServicePayment(bank)).toThrow();
});

it("rejects mismatched approvals, input, sender, amount and scope",()=>{
  for(const change of [{approved:false},{inputApproved:false},{serviceId:"webvtt"},{experimentId:1},{replyId:"missing"},{input:""}])
    expect(()=>issueServiceOrder({...request,...change})).toThrow();
  withSales(db=>db.prepare("UPDATE sales_replies SET text='Not accepting today'").run());
  expect(()=>issueServiceOrder(request)).toThrow();
  withSales(db=>db.prepare(`UPDATE sales_replies SET text='I accept csv-cleanup AUD $49.00',"from"='other@example.invalid'`).run());
  expect(()=>issueServiceOrder(request)).toThrow();
  expect(serviceOrders()).toEqual([]);
});

it("quarantines changed input without publishing or repeating work",()=>{
  const order=issueServiceOrder(request);
  confirmServicePayment(settle(order.reference));
  withSales(db=>db.exec("UPDATE service_orders SET input='changed'"));
  expect(fulfilServiceOrders()).toBe(0);
  expect(serviceOrders()[0]).toMatchObject({review:true,ready:false});
  expect(()=>downloadServiceOrder(order.token)).toThrow();
});

it("does not accept a legacy download timestamp after an interrupted retry",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  const legacyStamp=Date.now();
  withSales(db=>{
    db.prepare("UPDATE service_orders SET downloadedAt=? WHERE reference=?").run(legacyStamp,reference);
    db.exec("ALTER TABLE service_orders DROP COLUMN downloadAttempts");
    db.exec("ALTER TABLE service_orders DROP COLUMN transmittedAt");
  });
  downloadServiceOrder(token); // The transport disconnects before completion.
  expect(()=>acceptServiceDelivery({reference,evidence:"Buyer confirmed the delivered file",approved:true})).toThrow(/verified buyer download/i);
  expect(serviceOrders()[0].transmittedAt).toBeNull();
  downloadServiceOrder(token).complete();
  expect(serviceOrders()[0].transmittedAt).toEqual(expect.any(Number));
});

it("replaces an expired service offer with a fresh approval identity",async()=>{
  const {salesLead, salesDraftReviews, replaceSalesDraft, claimSalesMail}=await import("../sales.js");
  const {operationStore}=await import("../commerce/commercial-mandate.js");
  operationStore(true,db=>db.exec("CREATE TABLE ventures(key TEXT,state TEXT); INSERT INTO ventures VALUES ('demand:2','active')"));
  withSales(db=>{
    db.exec("DELETE FROM sales_replies");
    db.exec("UPDATE sales_messages SET state='draft',sentAt=NULL,quoteExpiresAt=1 WHERE id='sent'");
    db.exec("UPDATE service_quotes SET expiresAt=1 WHERE messageId='sent'");
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES (1,'parent','AU','inbound',?,60)").run(Date.now());
    db.exec("UPDATE demand_experiments SET parentId=1 WHERE id=2");
  });
  const lead=salesLead("buyer");
  expect(salesDraftReviews([lead])[0].review).toMatchObject({staleTerms:true,blocked:false});
  expect(()=>claimSalesMail("sent","sales@example.invalid",true)).toThrow(/replace/i);
  const replacement=replaceSalesDraft("buyer","sent");
  expect(replacement.review.draft.id).not.toBe("sent");
  expect(replacement.review).toMatchObject({staleTerms:false,blocked:false});
  expect(()=>claimSalesMail(replacement.review.draft.id,"sales@example.invalid",false)).toThrow(/approve/i);
});

it("rejects corrupted frozen output even if its stored digest is replaced",async()=>{
  const {createHash}=await import("node:crypto");
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  expect(fulfilServiceOrders()).toBe(1);
  const transfer=downloadServiceOrder(token);
  const corrupted=JSON.stringify({...transfer.file,content:"Invalid replacement"});
  withSales(db=>db.prepare("UPDATE service_orders SET output=?,checksum=? WHERE reference=?")
    .run(corrupted,createHash("sha256").update(corrupted).digest("hex"),reference));
  expect(()=>downloadServiceOrder(token)).toThrow();
  expect(()=>transfer.complete()).toThrow();
  expect(serviceOrders()[0].transmittedAt).toBeNull();
});
