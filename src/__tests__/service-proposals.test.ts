import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {operationStore} from "../commerce/commercial-mandate.js";
import {recordProposalCapacity,proposalFloor} from "../commerce/service-proposals.js";

let home:string;
beforeEach(()=>{
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  home=mkdtempSync(join(tmpdir(),"proposal-test-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"registered-taxable",approved:true}));
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

it("prices the floor from evidenced delivery time, all-in costs and GST",()=>{
  expect(()=>proposalFloor("csv-cleanup")).toThrow();
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,
    evidence:"Measured fixture run and available delivery hours",approved:true});
  expect(proposalFloor("csv-cleanup")).toMatchObject({floorCents:2420,availableSlots:2});
  expect(()=>recordProposalCapacity({serviceId:"csv-cleanup",minutes:1,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"fixture",approved:true})).toThrow();
});

import * as mandate from "../commerce/commercial-mandate.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {initializeProposal,latestProposal,reviseServiceProposal,acceptedProposalFor,checkProposal} from "../commerce/service-proposals.js";
import {issueServiceOrder,serviceInvoice} from "../commerce/service-orders.js";
import {correctiveControlCopyTemplateHash} from "../commerce/commercial-corrective-experiment.js";
import {offerReviewContext,recordOfferReviewEvidence} from "../commerce/offer-validation.js";
import {saveOfferReviewEvidence} from "../commerce/offer-review-evidence.js";

function observe(id:string,lead:string,at:number){
  withSales(db=>db.prepare(
    "INSERT INTO demand_observations(id,experimentId,kind,leadId,sourceUrl,evidence,recordedAt,details) VALUES (?,2,'buyer-request',?,'https://example.com/request',?,?, '{}')"
  ).run(id,lead,"Problem "+id,at));
}
function review(observationId:string,observedAt:number){
  return {observationId,observedAt,buyerProblem:"Original problem",urgency:"This week",
    workaround:"Manual",price:{currency:"AUD" as const,amountMinor:3000,source:"https://example.com/price"},
    cost:{currency:"AUD" as const,cashMinor:200,labourMinutes:20,hourlyMinor:6000,source:"https://example.com/cost"},
    payment:{terms:"Upfront",source:"https://example.com/payment"}};
}
it("selects the latest observation for the quoted buyer within the trial",()=>{
  draft();
  otherBuyer();
  const now=Date.now();
  const evidence=review("buyer-a",now-3000);
  observe("buyer-a","buyer",now-4000);
  recordOfferReviewEvidence(2,evidence);
  observe("buyer-b","other-buyer",now-2000);
  expect(offerReviewContext(2).observationId).toBe("buyer-b");
  const revise=()=>reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true});
  const first=revise();
  if(first.blocked)throw Error(first.reason);
  expect(first.proposal.quoteEvidence?.offer).toMatchObject({observationId:"buyer-a",reviewEvidence:evidence});
  // A newer observation for A supersedes A's older reviewed evidence.
  observe("buyer-a-new","buyer",now-1000);
  const second=revise();
  if(second.blocked)throw Error(second.reason);
  expect(second.proposal.quoteEvidence?.offer).toMatchObject({observationId:"buyer-a-new"});
  expect(second.proposal.quoteEvidence?.offer?.reviewEvidence).toBeUndefined();
  observe("buyer-a-future","buyer",now+86400000);
  const future=revise();
  if(future.blocked)throw Error(future.reason);
  expect(future.proposal.quoteEvidence?.offer).toBeNull();
});

it("applies and stamps only the active persisted corrective copy on a fresh proposal",()=>{
  draft(false);
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER);
      CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
      CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER);
      CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyers(id TEXT,owner TEXT,review INTEGER,suppressed INTEGER);`);
    const baselineBuyerIds=["buyer-fixture",...Array.from({length:9},(_,i)=>"buyer-"+i)];
    const plan={variable:"message",corrective:{id:"corrective-fixture-1",businessId:"b1",trialId:2,status:"selected",
      market:"AU",channel:"inbound",offerVersion:"standard",controlCopyTemplateHash:correctiveControlCopyTemplateHash,startedAt:now-1,
      endsAt:now+48*60*60_000,baselineBuyerIds}};
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,?,1)").run(now-10);
    db.prepare("INSERT INTO portfolio_buyers VALUES('buyer-fixture','b1',0,0)").run();
    db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?, 'buyer-fixture')")
      .run(createHash("sha256").update("email:buyer@example.invalid").digest("hex"));
    db.prepare("INSERT INTO commercial_experiments VALUES('b1',?,?)").run(new Date(now).toISOString().slice(0,10),JSON.stringify(plan));
  });
  const expiry=withSales(db=>{
    const quote=db.prepare("SELECT expiresAt FROM service_quotes WHERE messageId='draft'").get() as {expiresAt:number};
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",quote.expiresAt);
    return quote.expiresAt;
  });
  expect(expiry).toBeGreaterThan(now);
  expect(withSales(db=>latestProposal(db,"draft"))).toMatchObject({experimentVariant:"message",
    commercialExperimentId:"corrective-fixture-1",body:expect.stringContaining("Here is the scope and price for your requested work.")});
});
it("freezes the trial identity and exact default proposal copy on baseline drafts",()=>{
  draft();
  const proposal=withSales(db=>latestProposal(db,"draft"));
  expect(proposal?.commercialIdentity).toMatchObject({market:"AU",channel:"inbound",offerVersion:"standard",
    controlCopyVersion:"proposal-default-v1",controlCopyTemplateHash:correctiveControlCopyTemplateHash,
    controlCopyHash:createHash("sha256").update(proposal?.body??"").digest("hex")});
});
it("does not send changed copy to a recipient outside the frozen corrective cohort",()=>{
  draft(false);
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER);
      CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
      CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER);
      CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyers(id TEXT,owner TEXT,review INTEGER,suppressed INTEGER);`);
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,?,1)").run(now-10);
    db.prepare("INSERT INTO portfolio_buyers VALUES('buyer-fixture','b1',0,0)").run();
    db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?, 'buyer-fixture')")
      .run(createHash("sha256").update("email:buyer@example.invalid").digest("hex"));
    db.prepare("INSERT INTO commercial_experiments VALUES('b1',?,?)").run(new Date(now).toISOString().slice(0,10),
      JSON.stringify({variable:"message",corrective:{id:"corrective-outside-cohort",businessId:"b1",trialId:2,
        status:"selected",market:"AU",channel:"inbound",offerVersion:"standard",
        controlCopyTemplateHash:correctiveControlCopyTemplateHash,startedAt:now-1,
        endsAt:now+48*60*60_000,baselineBuyerIds:["another-buyer"]}}));
  });
  withSales(db=>{
    const quote=db.prepare("SELECT expiresAt FROM service_quotes WHERE messageId='draft'").get() as {expiresAt:number};
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",quote.expiresAt);
  });
  expect(withSales(db=>latestProposal(db,"draft"))).not.toHaveProperty("commercialExperimentId");
  expect(withSales(db=>latestProposal(db,"draft"))).not.toHaveProperty("experimentVariant");
});
it("holds changed copy when the current trial no longer matches the frozen offer identity",()=>{
  draft(false);
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER);
      CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
      CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER);
      CREATE TABLE portfolio_buyer_keys(key TEXT,buyer TEXT);
      CREATE TABLE portfolio_buyers(id TEXT,owner TEXT,review INTEGER,suppressed INTEGER);`);
    const baselineBuyerIds=["buyer-fixture",...Array.from({length:9},(_,i)=>"buyer-"+i)];
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,?,1)").run(now-10);
    db.prepare("INSERT INTO portfolio_buyers VALUES('buyer-fixture','b1',0,0)").run();
    db.prepare("INSERT INTO portfolio_buyer_keys VALUES(?, 'buyer-fixture')")
      .run(createHash("sha256").update("email:buyer@example.invalid").digest("hex"));
    db.prepare("INSERT INTO commercial_experiments VALUES('b1',?,?)").run(new Date(now).toISOString().slice(0,10),
      JSON.stringify({variable:"message",corrective:{id:"corrective-changed-trial",businessId:"b1",trialId:2,
        status:"selected",market:"NZ",channel:"inbound",offerVersion:"standard",
        controlCopyTemplateHash:correctiveControlCopyTemplateHash,startedAt:now-1,
        endsAt:now+48*60*60_000,baselineBuyerIds}}));
  });
  withSales(db=>{
    const quote=db.prepare("SELECT expiresAt FROM service_quotes WHERE messageId='draft'").get() as {expiresAt:number};
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",quote.expiresAt);
  });
  expect(withSales(db=>latestProposal(db,"draft"))).not.toHaveProperty("commercialExperimentId");
});
it("does not stamp a correction that belongs to another trial",()=>{
  draft(false);
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER);
      CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
      CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER);`);
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,?,1)").run(now-10);
    db.prepare("INSERT INTO commercial_experiments VALUES('b1',?,?)").run(new Date(now).toISOString().slice(0,10),
      JSON.stringify({trialId:2,variable:"message",corrective:{id:"other-trial",trialId:3,status:"selected",startedAt:now-1,
        endsAt:now+48*60*60_000}}));
  });
  withSales(db=>{
    const quote=db.prepare("SELECT expiresAt FROM service_quotes WHERE messageId='draft'").get() as {expiresAt:number};
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",quote.expiresAt);
  });
  expect(withSales(db=>latestProposal(db,"draft"))).not.toHaveProperty("commercialExperimentId");
});
it("does not apply an unverified held correction through the legacy draft path",()=>{
  draft(false);
  const now=Date.now();
  operationStore(true,db=>{
    db.exec(`CREATE TABLE discovery_trial_bindings(businessId TEXT,trialId INTEGER,serviceId TEXT,enabled INTEGER,approvedAt INTEGER,revision INTEGER);
      CREATE TABLE commercial_experiments(businessId TEXT,day TEXT,body TEXT);
      CREATE TABLE commercial_experiment_stops(businessId TEXT,day TEXT,reason TEXT,at INTEGER);`);
    db.prepare("INSERT INTO discovery_trial_bindings VALUES('b1',2,'csv-cleanup',1,?,1)").run(now-10);
    db.prepare("INSERT INTO commercial_experiments VALUES('b1',?,?)").run(new Date(now).toISOString().slice(0,10),
      JSON.stringify({variable:"message",corrective:{id:"held-fixture",trialId:2,status:"inconclusive",startedAt:now,
        endsAt:now+48*60*60_000}}));
  });
  withSales(db=>{
    const quote=db.prepare("SELECT expiresAt FROM service_quotes WHERE messageId='draft'").get() as {expiresAt:number};
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",quote.expiresAt);
  });
  expect(withSales(db=>latestProposal(db,"draft"))).toMatchObject({body:expect.not.stringContaining(
    "Here is the scope and price for your requested work.")});
  expect(withSales(db=>latestProposal(db,"draft"))).not.toHaveProperty("commercialExperimentId");
});

it("allows missing buyer evidence without borrowing another buyer's observation",()=>{
  draft();
  otherBuyer();
  observe("other","other-buyer",Date.now()-1000);
  const result=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true});
  if(result.blocked)throw Error(result.reason);
  expect(result.proposal.quoteEvidence?.offer).toBeNull();
});

function otherBuyer(){
  withSales(db=>db.prepare(
    "INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email) VALUES ('other-buyer','Other','https://example.com','Evidence',?,'qualified','other@example.invalid')"
  ).run(Date.now()-9000));
}

it("reports unreadable research instead of treating it as missing",()=>{
  draft();
  withSales(db=>db.exec("ALTER TABLE demand_observations RENAME COLUMN recordedAt TO brokenTime"));
  expect(reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true}))
    .toMatchObject({blocked:true,reason:expect.stringContaining("recordedAt")});
});

it("preserves the stale status of a buyer's recorded review",()=>{
  draft();
  const now=Date.now();
  observe("stale","buyer",now-31*86400000);
  saveOfferReviewEvidence(2,review("stale",now-31*86400000));
  const result=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true});
  if(result.blocked)throw Error(result.reason);
  expect(result.proposal.quoteEvidence?.offer?.reviewEvidence).toMatchObject({observationId:"stale",current:false});
});

it("keeps the quote-time observation and capacity when research is replaced",()=>{
  draft();
  const now=Date.now();
  observe("original","buyer",now-2000);
  const evidence=review("original",now-1000);
  recordOfferReviewEvidence(2,evidence);
  const result=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true});
  if(result.blocked)throw Error(result.reason);
  const pinned=result.proposal.quoteEvidence;
  expect(pinned).toMatchObject({offer:{observationId:"original",reviewEvidence:evidence},
    capacity:{availableMinutes:40,minutes:20,floorCents:2420,evidence:"Measured fixture"}});
  expect(result.proposal.body).not.toContain("Original problem");
  observe("replacement","buyer",now+1);
  expect(withSales(db=>latestProposal(db,"draft")!.quoteEvidence)).toEqual(pinned);
  withSales(db=>{
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(now-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(result.proposal.acceptance,Date.now());
  });
  const order=issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    approved:true,inputApproved:true,input:"city,total\nPerth,10"});
  expect(acceptedProposalFor(order.reference)?.proposal.quoteEvidence).toEqual(pinned);
});

function draft(initialize=true){
  withFinance(f=>f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"}));
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+30*86400000,evidence:"Measured fixture",approved:true});
  withSales(db=>db.transaction(()=>{
    demandStore(db);serviceQuoteSchema(db);
    const now=Date.now(),expiry=now+86400000;
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,'csv-cleanup')").run(now-9000);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    const quote=serviceQuote("csv-cleanup",expiry);
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('draft','buyer',?,?,'draft',?,'quote')").run(quote.subject,quote.body,now-7000);
    db.prepare("INSERT INTO service_quotes VALUES ('draft',2,'csv-cleanup',?,?)").run(quote.priceCents,expiry);
    if(initialize)initializeProposal(db,"draft","buyer",2,"csv-cleanup",expiry);
  })());
}
it("revises within the floor, records exceptions and accepts only the exact sent revision once",()=>{
  draft();
  const first=withSales(db=>latestProposal(db,"draft")!);
  expect(first.body).toContain("Scope:");
  expect(first.body).toContain("Exclusions:");
  expect(reviseServiceProposal({messageId:"draft",priceCents:2000,turnaroundHours:48,approved:true})).toMatchObject({blocked:true});
  expect(reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true,claims:"Guaranteed savings"})).toMatchObject({blocked:true});
  const result=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,approved:true});
  if(result.blocked)throw Error(result.reason);
  const p=result.proposal;
  expect(p.revision).toBe(2);
  expect(p.acceptance).toContain("AUD $30.00 proposal 2");
  withSales(db=>{
    checkProposal(db,"draft",p.body,2,"csv-cleanup");
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  });
  const req={leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",approved:true,inputApproved:true,input:"city,total\nPerth,10"};
  expect(mandate.commercialEnabled()).toBe(true);
  const order=issueServiceOrder(req);
  expect(order.priceCents).toBe(3000);
  expect(issueServiceOrder(req)).toEqual(order);
  expect(acceptedProposalFor(order.reference)).toMatchObject({replyId:"reply",proposal:{revision:2,currency:"AUD",priceCents:3000,seller:{name:"Fixture"}}});
  expect(()=>issueServiceOrder({...req,input:"city,total\nSydney,20"})).toThrow();
});
it("binds an owner-entered delivery date to the exact quote and accepted proposal",()=>{
  draft();
  const deliveryBy=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const result=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,deliveryBy,approved:true});
  if(result.blocked)throw Error(result.reason);
  const p=result.proposal;
  expect(p.deliveryBy).toBe(deliveryBy);
  expect(p.body).toContain(`Delivery by ${deliveryBy} (UTC).`);
  expect(p.acceptance).toContain("proposal 2");
  withSales(db=>{
    checkProposal(db,"draft",p.body,2,"csv-cleanup");
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  });
  const order=issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    approved:true,inputApproved:true,input:"city,total\nPerth,10"});
  expect(acceptedProposalFor(order.reference)?.proposal).toMatchObject({deliveryBy,acceptance:p.acceptance});
  expect(serviceInvoice(order.reference).invoice).toContain(`Delivery by ${deliveryBy} (UTC).`);
});
it("makes a changed delivery date a new acceptance and rejects impossible or expired dates",()=>{
  draft();
  const firstDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const secondDate=new Date(Date.now()+8*86400000).toISOString().slice(0,10);
  const first=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,deliveryBy:firstDate,approved:true});
  const second=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,deliveryBy:secondDate,approved:true});
  if(first.blocked || second.blocked)throw Error("Expected supported dated revisions.");
  expect(second.proposal.revision).toBe(first.proposal.revision+1);
  expect(second.proposal.acceptance).not.toBe(first.proposal.acceptance);
  expect(second.proposal.body).toContain(`Delivery by ${secondDate} (UTC).`);
  expect(reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,deliveryBy:"2027-02-30",approved:true})).toMatchObject({blocked:true});
  expect(reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,
    deliveryBy:new Date(Date.now()-2*86400000).toISOString().slice(0,10),approved:true})).toMatchObject({blocked:true});
  expect(reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:72,
    deliveryBy:new Date(Date.now()+2*86400000).toISOString().slice(0,10),approved:true})).toMatchObject({blocked:true});
  withSales(db=>{
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('old-date-reply','buyer','buyer@example.invalid',?,?)").run(first.proposal.acceptance,Date.now()-1000);
  });
  expect(()=>issueServiceOrder({leadId:"buyer",replyId:"old-date-reply",experimentId:2,serviceId:"csv-cleanup",
    approved:true,inputApproved:true,input:"city,total\nPerth,10"})).toThrow(/exact sent quote/);
});
it("rejects superseded and expired acceptance and changed capacity",()=>{
  draft();
  const p=withSales(db=>latestProposal(db,"draft")!);
  withSales(db=>{
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('new','buyer','new','new','sent',?,'quote')").run(Date.now());
  });
  const req={leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",approved:true,inputApproved:true,input:"city,total\nPerth,10"};
  expect(()=>issueServiceOrder(req)).toThrow();
  withSales(db=>db.prepare("DELETE FROM sales_messages WHERE id='new'").run());
  const clock=vi.spyOn(Date,"now").mockReturnValue(p.expiresAt+1);
  try{expect(()=>issueServiceOrder(req)).toThrow();}finally{clock.mockRestore();}
  expect(proposalFloor("csv-cleanup").availableSlots).toBe(1);
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:30000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Revised fixture cost",approved:true});
  expect(()=>issueServiceOrder(req)).toThrow();
});

import {copySchema} from "../commerce/business-copies.js";
import {bindBusinessInbox} from "../commerce/business-sellers.js";
import {decideCommunication} from "../commerce/communication-mandate.js";
import {decideCommunicationChannel} from "../commerce/communication-channel.js";
import {queueApprovedProposal,resolveProposalDispatch} from "../commerce/proposal-delivery.js";
import {dispatchCommunicationEffect} from "../commerce/communication-effects.js";
import {withSalesLock} from "../dispatch-lock.js";
import * as tools from "../integrations/business-sales.js";

it("requires a claimed exact proposal and rechecks standing authority before a scoped send",async()=>{
  draft();
  withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
  withSales(db=>{
    copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId) VALUES ('copy','csv-cleanup','Fixture','fixture','{}',2)").run();
    bindBusinessInbox(db,"copy","seller@example.invalid");
  });
  const expiresAt=Date.now()+86400000;
  decideCommunication({businessId:"copy",seller:"seller@example.invalid",offerId:"csv-cleanup",channel:"email",
    recipients:["buyer@example.invalid"],classes:["introduction","reply"],maxPerRecipient:5,windowHours:24,maxPerWindow:10,expiresAt},0,true);
  decideCommunicationChannel({businessId:"copy",seller:"seller@example.invalid",offerId:"csv-cleanup",revision:1,
    lawfulBasis:"Fixture jurisdiction and consent",platformBasis:"Fixture mailbox rules",expiresAt,approved:true});
  vi.spyOn(tools,"businessSalesStatus").mockReturnValue({mailboxActive:true,email:"seller@example.invalid",pending:false,
    reservedMills:0,allowanceMills:100,costs:{send:1}} as unknown as ReturnType<typeof tools.businessSalesStatus>);
  const revision=reviseServiceProposal({messageId:"draft",priceCents:3000,turnaroundHours:48,approved:true});
  expect(revision.blocked).toBe(false);
  const effect=queueApprovedProposal("draft","seller@example.invalid")!;
  await withSalesLock(home,async lease=>{
    let sends=0;
    await expect(dispatchCommunicationEffect(lease,effect.id,resolveProposalDispatch,async()=>{
      sends++;return {id:"fixture",threadId:"thread"};
    })).rejects.toThrow();
    expect(sends).toBe(0);
  });
  // A blocked effect can be requeued after the owner claims the exact message.
  withSales(db=>db.prepare("UPDATE sales_messages SET state='sending',account=? WHERE id='draft'").run("seller@example.invalid"));
  const retried=queueApprovedProposal("draft","seller@example.invalid")!;
  await withSalesLock(home,async lease=>{
    const sent=await dispatchCommunicationEffect(lease,retried.id,resolveProposalDispatch,async()=>({id:"fixture",threadId:"thread"}));
    expect(sent.receipt).toEqual({id:"fixture",threadId:"thread"});
    await expect(dispatchCommunicationEffect(lease,retried.id,resolveProposalDispatch,async()=>({id:"duplicate",threadId:"thread"}))).rejects.toThrow();
  });
});

import {exceptionInbox,decideDealException} from "../commerce/deal-exceptions.js";

import {copySchema} from "../commerce/business-copies.js";
function business(){
  withSales(db=>{
    copySchema(db);
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot,experimentId) VALUES ('business-a','csv-cleanup','Fixture Brand','fixture brand','{}',2)").run();
  });
}
it("shows a specific out-of-catalogue price for owner review and applies it once",()=>{
  draft(); business();
  const result=reviseServiceProposal({messageId:"draft",priceCents:5900,turnaroundHours:48,approved:true});
  expect(result).toMatchObject({blocked:true});
  const [item]=exceptionInbox();
  expect(item).toMatchObject({messageId:"draft",buyer:"test",recipient:"buyer@example.invalid",
    requested:{priceCents:5900,turnaroundHours:48},state:"pending"});
  expect(item.sample).toContain("/api/commercial-operation/example/csv-cleanup");
  expect(item.callBrief).toBeTruthy();
  expect(item.consequence).toBeTruthy();
  const approved=decideDealException({id:item.id,revision:item.revision,decision:"approve",confirmed:true});
  expect(approved).toMatchObject({state:"approved"});
  expect(exceptionInbox()).toHaveLength(0);
  const p=withSales(db=>latestProposal(db,"draft")!);
  expect(p.priceCents).toBe(5900);
  withSales(db=>expect(checkProposal(db,"draft",p.body,2,"csv-cleanup").priceCents).toBe(5900));
  expect(()=>decideDealException({id:item.id,revision:item.revision,decision:"approve",confirmed:true})).toThrow();
});

it("rejects stale exception decisions after permission or terms change",()=>{
  draft(); business();
  reviseServiceProposal({messageId:"draft",priceCents:5900,turnaroundHours:48,approved:true});
  const [item]=exceptionInbox();
  withSales(db=>db.prepare("UPDATE sales_leads SET consentAt=NULL WHERE id='buyer'").run());
  expect(()=>decideDealException({id:item.id,revision:item.revision,decision:"approve",confirmed:true})).toThrow();
  expect(()=>decideDealException({id:item.id,revision:item.revision,decision:"decline",confirmed:true})).toThrow();
});

it("holds the old draft while a decision is pending and revises only within the normal limits",()=>{
  draft(); business();
  reviseServiceProposal({messageId:"draft",priceCents:4900,turnaroundHours:48,approved:true});
  const original=withSales(db=>latestProposal(db,"draft")!);
  reviseServiceProposal({messageId:"draft",priceCents:5900,turnaroundHours:48,approved:true});
  const [item]=exceptionInbox();
  expect(()=>withSales(db=>checkProposal(db,"draft",original.body,2,"csv-cleanup"))).toThrow();
  expect(()=>decideDealException({id:item.id,revision:item.revision,decision:"revise",confirmed:true,
    terms:{priceCents:1000,turnaroundHours:48,currency:"AUD"}})).toThrow();
  expect(decideDealException({id:item.id,revision:item.revision,decision:"revise",confirmed:true,
    terms:{priceCents:4000,turnaroundHours:72,currency:"AUD"}})).toMatchObject({state:"revised"});
  const p=withSales(db=>latestProposal(db,"draft")!);
  withSales(db=>expect(checkProposal(db,"draft",p.body,2,"csv-cleanup").priceCents).toBe(4000));
  expect(()=>decideDealException({id:item.id,revision:item.revision,decision:"approve",confirmed:true})).toThrow();
});

it("honours the exact approved exceptional quote on buyer acceptance",()=>{
  draft(); business();
  reviseServiceProposal({messageId:"draft",priceCents:5900,turnaroundHours:48,approved:true});
  const [item]=exceptionInbox();
  decideDealException({id:item.id,revision:item.revision,decision:"approve",confirmed:true});
  const p=withSales(db=>latestProposal(db,"draft")!);
  withSales(db=>{
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  });
  const order=issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    approved:true,inputApproved:true,input:"city,total\nPerth,10"});
  expect(order.priceCents).toBe(5900);
});
