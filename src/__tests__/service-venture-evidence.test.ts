import { afterEach,beforeEach,it,expect,vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { serviceQuoteSchema, serviceQuote } from "../commerce/service-quotes.js";
import { selectServices,catalogueRevision } from "../commerce/service-mandate.js";
import { acceptServiceDelivery,issueServiceOrder,confirmServicePayment,reverseServicePayment,
  downloadServiceOrder,fulfilServiceOrders } from "../commerce/service-orders.js";

import * as mandate from "../commerce/commercial-mandate.js";
import {activeCommercialTerm} from "./fixtures/commercial-term-fixture.js";
const state={enabled:true};
let home:string;
const request={serviceId:"csv-cleanup",experimentId:2,leadId:"buyer",replyId:"reply",approved:true,
  inputApproved:true,input:"city,total\nPerth,10\nPerth,10\nSydney,5"};
const settle=(reference:string)=>({reference,statementId:"stmt-1",amountAud:"49.00",approved:true,
  date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});

beforeEach(()=>{
  state.enabled=true;
  vi.spyOn(mandate,"commercialEnabled").mockImplementation(()=>state.enabled);
  vi.spyOn(mandate,"commercialMandate").mockReturnValue(activeCommercialTerm());
  home=mkdtempSync(join(tmpdir(),"service-order-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  selectServices([request.serviceId],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  withSales(db=>{
    demandStore(db);
    serviceQuoteSchema(db);
    const now=Date.now(), expires=now+60000;
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,serviceId) VALUES(1,'template','AU','inbound',?,60,'service-template')").run(now-11000);
    const quote=serviceQuote(request.serviceId,expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,?)").run(now-10000,request.serviceId);
    db.prepare("UPDATE demand_experiments SET parentId=1 WHERE id=2").run();
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind) VALUES ('sent','buyer','quote',?,'sent',?,?,'quote')").run(quote.body,now-7000,now-6000);
    db.prepare("INSERT INTO service_quotes(messageId,experimentId,serviceId,priceCents,expiresAt) VALUES ('sent',2,?,?,?)").run(request.serviceId,quote.priceCents,expires);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid','I accept csv-cleanup AUD $49.00',?)").run(now-5000);
  });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

import { growthService } from "../commerce/growth-service.js";
import { reconcileVentures, venturePage } from "../commerce/ventures.js";
import { ventureEvidence } from "../commerce/venture-evidence.js";
import { recordServiceCost,recordServiceCostComponent,recordServiceLabor } from "../commerce/service-mandate.js";

it("counts exact service quotes and holds attribution until verified download, cost and reconciliation",()=>{
  const evidence=()=>ventureEvidence(Date.now());
  expect(evidence()).toHaveLength(1);
  expect(evidence()[0]).toMatchObject({key:"demand:2",name:expect.stringContaining("CSV cleanup"),exposure:1,pending:true,orders:0,netCents:null});
  const {reference,token}=issueServiceOrder(request);
  expect(evidence()[0]).toMatchObject({pending:true,orders:1,netCents:null});
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  expect(evidence()[0]).toMatchObject({pending:true,netCents:null});
  downloadServiceOrder(token).complete();
  expect(evidence()[0]).toMatchObject({pending:true,netCents:null});
  recordServiceCost(reference,400,"Confirmed fixture cost");
  expect(()=>acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"})).toThrow(/acquisition and fees/i);
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-SVC-1",evidence:"Owner reviewed fixture source; no paid acquisition was used",approved:true});
  expect(()=>acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"})).toThrow(/acquisition and fees/i);
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-SVC-1",evidence:"Owner reviewed fixture bank receipt; no processor fee applied",approved:true});
  expect(()=>acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"})).toThrow(/Owner time/);
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-1",evidence:"Owner confirmed no direct labor was required",approved:true});
  expect(evidence()[0]).toMatchObject({pending:true,netCents:null});
  acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"});
  recordServiceCost(reference,400,"Confirmed fixture cost");
  expect(()=>recordServiceCost(reference,0,"Changed after acceptance")).toThrow(/pinned/);
  expect(()=>recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-LATE-1",evidence:"Late source",approved:true})).toThrow(/pinned/);
  expect(()=>recordServiceCost("SV00000000000000",400,"Unrelated cost")).toThrow(/originating/);
  growthService({action:"reconcile",approved:true,evidence:"Confirmed fixture costs",cashExpensesCents:0,
    laborCents:0,holdsCents:0,otherCommitmentsCents:0});
  expect(evidence()[0]).toMatchObject({pending:false,orders:1,netCents:4500});
  const review=()=>{
    const now=Date.now();
    reconcileVentures(ventureEvidence(now),now);
    const page=venturePage();
    expect(page.items).toHaveLength(1);
    return page.items[0];
  };
  const retained=review();
  expect(retained).toMatchObject({state:"profitable",netCents:4500,
    reason:expect.stringContaining("Customer acceptances on active payments: 1.")});
  expect(review()).toEqual(retained);
  reverseServicePayment({reference,approved:true,reason:"Fixture reversal"});
  const held=review();
  expect(held).toMatchObject({state:"active",netCents:null,
    reason:expect.stringContaining("Customer acceptances on active payments: 0. Reversed payments: 1.")});
  expect(review()).toEqual(held);
  expect(evidence()[0]).toMatchObject({pending:true,netCents:null});
});

it("keeps interrupted requests distinct from transmitted and customer-accepted orders",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  downloadServiceOrder(token);
  const trial=()=>ventureEvidence(Date.now())[0];
  expect(trial()).toMatchObject({pending:true,netCents:null,
    evidence:expect.stringContaining("Download attempts: 1. Orders transmitted: 0. Customer acceptances on active payments: 0.")});
  const retry=downloadServiceOrder(token);
  retry.complete();
  retry.complete();
  expect(trial()).toMatchObject({pending:true,netCents:null,
    evidence:expect.stringContaining("Download attempts: 2. Orders transmitted: 1. Customer acceptances on active payments: 0.")});
  recordServiceCost(reference,400,"Confirmed fixture cost");
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-SVC-3",evidence:"Owner reviewed fixture source; no paid acquisition was used",approved:true});
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-SVC-3",evidence:"Owner reviewed fixture bank receipt; no processor fee applied",approved:true});
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-2",evidence:"Owner confirmed no direct labor was required",approved:true});
  acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"});
  expect(trial().evidence).toContain("Download attempts: 2. Orders transmitted: 1. Customer acceptances on active payments: 1.");
});

it("holds legacy acceptance evidence after an interrupted retry",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  downloadServiceOrder(token).complete();
  recordServiceCost(reference,400,"Confirmed fixture cost");
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-SVC-4",evidence:"Owner reviewed fixture source; no paid acquisition was used",approved:true});
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-SVC-4",evidence:"Owner reviewed fixture bank receipt; no processor fee applied",approved:true});
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-3",evidence:"Owner confirmed no direct labor was required",approved:true});
  acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file in follow-up email"});
  withSales(db=>db.exec("ALTER TABLE service_orders DROP COLUMN transmittedAt"));
  downloadServiceOrder(token);
  expect(()=>acceptServiceDelivery({reference,approved:true,evidence:"Customer confirmed again"})).toThrow(/verified buyer download/i);
  expect(ventureEvidence(Date.now())[0]).toMatchObject({pending:true,netCents:null,
    evidence:expect.stringContaining("Orders transmitted: 0. Customer acceptances on active payments: 0.")});
  downloadServiceOrder(token).complete();
  expect(ventureEvidence(Date.now())[0].evidence).toContain("Orders transmitted: 1. Customer acceptances on active payments: 1.");
});

import { serviceSignals } from "../commerce/service-discovery.js";

it("holds the same mismatched quote in both service and Venture projections",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference));
  fulfilServiceOrders();
  downloadServiceOrder(token).complete();
  recordServiceCost(reference,400,"Verified fixture cost");
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-SVC-4",evidence:"Owner reviewed fixture source; no paid acquisition was used",approved:true});
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-SVC-4",evidence:"Owner reviewed fixture bank receipt; no processor fee applied",approved:true});
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-4",evidence:"Owner confirmed no direct labor was required",approved:true});
  acceptServiceDelivery({reference,approved:true,evidence:"Customer accepted file"});
  growthService({action:"reconcile",approved:true,evidence:"Fixture costs",cashExpensesCents:0,
    laborCents:0,holdsCents:0,otherCommitmentsCents:0});
  expect(serviceSignals([request.serviceId])[0]).toMatchObject({offers:1,completed:1,netCents:4500});
  withSales(db=>db.prepare("UPDATE service_quotes SET priceCents=priceCents+1 WHERE messageId='sent'").run());
  expect(ventureEvidence(Date.now())[0]).toMatchObject({pending:true,netCents:null});
  expect(serviceSignals([request.serviceId])[0]).toMatchObject({completed:0,netCents:null,pending:true});
});

it("counts sent offers per organisation and holds uncertain sends without counting drafts",()=>{
  const now=Date.now();
  withSales(db=>{
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage) VALUES ('second','same','https://example.invalid/second','private',?,'qualified')").run(now);
    db.prepare("INSERT INTO demand_organizations VALUES ('buyer','org','private'),('second','org','private')").run();
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('second',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind) VALUES ('second-quote','second','quote','private','draft',?,NULL,'quote')").run(now);
    db.prepare("INSERT INTO service_quotes VALUES ('second-quote',2,'csv-cleanup',4900,?)").run(now+60000);
  });
  expect(ventureEvidence(now)[0]).toMatchObject({exposure:1,pending:true});
  expect(serviceSignals([request.serviceId],now)[0].offers).toBe(1);
  withSales(db=>db.prepare("UPDATE sales_messages SET state='unconfirmed' WHERE id='second-quote'").run());
  expect(serviceSignals([request.serviceId],now)[0]).toMatchObject({offers:1,pending:true});
  withSales(db=>db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='second-quote'").run(now));
  expect(serviceSignals([request.serviceId],now)[0].offers).toBe(1);
  expect(ventureEvidence(now)[0].exposure).toBe(1);
});

import {copySchema} from "../commerce/business-copies.js";
it("keeps named copies out of generic service ranking while retaining their Venture evidence",()=>{
  withSales(db=>{
    copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId) VALUES ('named','csv-cleanup','Named','named','{}',2)").run();
  });
  expect(ventureEvidence(Date.now())[0]).toMatchObject({key:"demand:2",exposure:1});
  expect(serviceSignals([request.serviceId])[0]).toMatchObject({offers:0,completed:0,netCents:null});
});
