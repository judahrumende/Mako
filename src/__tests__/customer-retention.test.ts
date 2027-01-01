import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileCustomerRepeats,retentionSnapshot} from "../commerce/customer-retention.js";
import {withSales} from "../sales-store.js";
import type {CustomerPayment} from "../commerce/customer-payment-ledger.js";

const evidence=vi.hoisted(()=>({
  orders:[] as Array<{reference:string;experimentId:number;serviceId:string;issuedAt:number;accepted:boolean;
    review:boolean;transmittedAt:number;priceCents:number;currency:string}>,
  bindings:{} as Record<string,{business:string;buyer:string;seller:{abn:string}}>,
  identities:{} as Record<string,string|null>,
  costs:new Map<string,number>(),
  components:new Map<string,{acquisitionCents:number;feeCents:number;acquisitionRecorded:boolean;feeRecorded:boolean}>(),
  labor:new Map<string,{minutes:number;costCents:number}>(),
  payments:[] as Array<Pick<CustomerPayment,"reference"|"business"|"cohort"|"sellerAbn"|"currency"|
    "amountCents"|"netCents"|"independentAt"|"state"|"history"|"paidAt">>
}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>evidence.orders}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(ref:string)=>evidence.bindings[ref]??null}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(ref:string)=>evidence.identities[ref]??null}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:evidence.payments})}));
vi.mock("../commerce/service-mandate.js",()=>({approvedServiceIds:()=>["csv-cleanup"],
  serviceCosts:()=>new Map(evidence.costs),serviceCostComponents:()=>new Map(evidence.components),serviceLabor:()=>new Map(evidence.labor)}));

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"customer-repeat-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  evidence.orders=[];
  evidence.bindings={};
  evidence.identities={};
  evidence.costs=new Map();
  evidence.components=new Map();
  evidence.labor=new Map();
  evidence.payments=[];
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

function addOrder(reference:string,experimentId:number,issuedAt:number,buyer="buyer@example.invalid",
  state:"settled"|"held"="settled"){
  evidence.orders.push({reference,experimentId,issuedAt,serviceId:"csv-cleanup",accepted:true,
    review:false,transmittedAt:issuedAt+1,priceCents:4900,currency:"AUD"});
  evidence.bindings[reference]={business:"Fixture",buyer,seller:{abn:"51824753556"}};
  evidence.identities[reference]="independent-buyer";
  evidence.payments.push({reference,business:"Fixture",cohort:String(experimentId),sellerAbn:"51824753556",
    currency:"AUD",amountCents:4900,netCents:state==="settled"?4900:0,independentAt:10,state,paidAt:issuedAt,
    history:[{observedAt:issuedAt,state,netCents:state==="settled"?4900:0}]});
}

function observePayment(index:number,state:CustomerPayment["state"],netCents:number){
  const payment=evidence.payments[index];
  payment.state=state;
  payment.netCents=netCents;
  payment.history.push({observedAt:payment.history.at(-1)!.observedAt+1,state,netCents});
}

function addThread(reference:string,leadId:string,buyer:string,experimentId=7,businessCopyId="fixture-business"){
  withSales(db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS business_copies(id TEXT PRIMARY KEY,experimentId INTEGER);
      CREATE TABLE IF NOT EXISTS service_orders(reference TEXT PRIMARY KEY,messageId TEXT NOT NULL,leadId TEXT NOT NULL,experimentId INTEGER NOT NULL);`);
    db.prepare("INSERT OR IGNORE INTO business_copies VALUES(?,?)").run(businessCopyId,experimentId);
    db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email)
      VALUES(?,?,?,? ,?,'qualified',?)`).run(leadId,"Fixture org","https://example.invalid/"+leadId,"Fixture buyer",100,buyer);
    db.prepare(`INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,threadId,account)
      VALUES(?,?,?,'Accepted order','sent',100,100,?,?)`).run("msg-"+reference,leadId,"Repeat order",reference,"sales@example.invalid");
    db.prepare("INSERT INTO service_orders(reference,messageId,leadId,experimentId) VALUES(?,?,?,?)")
      .run(reference,"msg-"+reference,leadId,experimentId);
  });
}

it("links a later order to its original cohort and counts only independently settled net revenue",()=>{
  addOrder("original",7,100);
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toEqual([]);
  addOrder("repeat",12,200,"buyer@example.invalid","held");
  addOrder("other-recipient",15,300,"other@example.invalid");
  evidence.identities["other-recipient"]="another-independent-buyer";
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toEqual([{reference:"repeat",originalReference:"original",cohort:"7",
    repeatCents:0,currency:"AUD"}]);
  observePayment(1,"settled",4900);
  evidence.payments[1].independentAt=null;
  expect(retentionSnapshot().links[0].repeatCents).toBe(0);
  evidence.payments[1].independentAt=20;
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links[0].repeatCents).toBe(4900);
  observePayment(1,"refunded",2900);
  expect(retentionSnapshot().links[0].repeatCents).toBe(2900);
  observePayment(1,"reversed",0);
  expect(retentionSnapshot().links[0].repeatCents).toBe(0);
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toHaveLength(1);
});

it("reports a 30-day retention denominator by independent organisation, with observed repeat time",()=>{
  const firstAt=Date.UTC(2026,0,2,12);
  addOrder("first-a",7,firstAt,"owner-a@example.invalid");
  addOrder("repeat-a",7,firstAt+21*86400000,"finance-a@example.invalid");
  addOrder("first-b",7,firstAt+86400000,"buyer-b@example.invalid");
  addOrder("first-a-other-business",8,firstAt,"owner-a@example.invalid");
  evidence.bindings["first-a-other-business"].business="Other fixture";
  evidence.payments[3].business="Other fixture";
  evidence.identities["first-a"]="buyer-org-a";
  evidence.identities["repeat-a"]="buyer-org-a";
  evidence.identities["first-b"]="buyer-org-b";
  evidence.identities["first-a-other-business"]="buyer-org-a";
  observePayment(1,"refunded",2900);
  addOrder("cancelled-a",7,firstAt+22*86400000,"shipping@example.invalid");
  evidence.orders.at(-1)!.accepted=false;
  evidence.identities["cancelled-a"]="buyer-org-a";
  addOrder("disputed-a",7,firstAt+22*86400000+12*3600000,"finance-a@example.invalid");
  evidence.identities["disputed-a"]="buyer-org-a";
  observePayment(5,"disputed",0);
  addOrder("reversed-a",7,firstAt+23*86400000,"finance-a@example.invalid");
  evidence.identities["reversed-a"]="buyer-org-a";
  observePayment(6,"reversed",0);
  addOrder("fully-refunded-first",7,firstAt+2*86400000,"owner-c@example.invalid");
  evidence.identities["fully-refunded-first"]="buyer-org-c";
  observePayment(7,"refunded",0);
  addOrder("repeat-after-full-refund",7,firstAt+7*86400000,"finance-c@example.invalid");
  evidence.identities["repeat-after-full-refund"]="buyer-org-c";
  addThread("first-a","lead-first-a","owner-a@example.invalid");
  addThread("repeat-a","lead-repeat-a","finance-a@example.invalid");
  addThread("first-b","lead-first-b","buyer-b@example.invalid");
  addThread("first-a-other-business","lead-first-a-other","owner-a@example.invalid",8,"other-business");
  addThread("cancelled-a","lead-cancelled-a","shipping@example.invalid");
  addThread("disputed-a","lead-disputed-a","finance-a@example.invalid");
  addThread("reversed-a","lead-reversed-a","finance-a@example.invalid");
  addThread("fully-refunded-first","lead-refunded-first","owner-c@example.invalid");
  addThread("repeat-after-full-refund","lead-repeat-refunded","finance-c@example.invalid");
  withSales(db=>{
    db.exec(`CREATE TABLE business_support(id TEXT PRIMARY KEY,copyId TEXT,reference TEXT,kind TEXT,evidence TEXT,at INTEGER,
      minutes INTEGER,costCents INTEGER,costEvidence TEXT,currency TEXT)`);
    db.prepare("INSERT INTO business_support VALUES(?,?,?,?,?,?,?,?,?,?)").run("support-1","fixture-business","first-a",
      "correction","Buyer requested correction",firstAt+2*86400000,42,375,"Owner time and verified correction expense","AUD");
  });
  reconcileCustomerRepeats();
  const links=retentionSnapshot(firstAt+40*86400000).links;
  expect(links.find(link=>link.reference==="repeat-a")).toMatchObject({originalReference:"first-a",cohort:"7",repeatCents:2900,currency:"AUD"});
  expect(links.some(link=>link.reference==="cancelled-a")).toBe(false);
  expect(links.find(link=>link.reference==="disputed-a")).toMatchObject({originalReference:"first-a",repeatCents:0});
  expect(links.find(link=>link.reference==="reversed-a")).toMatchObject({originalReference:"first-a",repeatCents:0});
  expect(links.find(link=>link.reference==="repeat-after-full-refund")).toMatchObject({
    originalReference:"fully-refunded-first",repeatCents:4900,
  });
  expect(links.some(link=>link.reference==="first-a-other-business")).toBe(false);

  const report=retentionSnapshot(firstAt+40*86400000) as {
    retentionCohorts?:Array<{businessId:string;cohort:string;month:string;currency:string;observationPeriodDays:number;
      independentOrganizations:number;distinctContacts:number;eligibleOrganizations:number;repeatOrganizations:number;
      repeatRate:number|null;medianTimeToRepeatDays:number|null;repeatTimeSamples:number;acceptedOrders:number;
      netReceiptsCents:number;supportOutcomes:number;supportMinutes:number|null;attributedCostCents:number|null;
      supportCostCents:number|null;netContributionCents:number|null;costEvidenceStatus:string;
      observationWindows:Array<{startsAt:number;endsAt:number;eligible:boolean;repeatAfterDays:number|null}>}>;
  };
  expect(report.retentionCohorts).toEqual([{
    businessId:"fixture-business",cohort:"7",month:"2026-01",currency:"AUD",observationPeriodDays:30,
    observedThrough:"2026-02-11",
    independentOrganizations:3,distinctContacts:5,eligibleOrganizations:3,repeatOrganizations:2,
    repeatRate:2/3,medianTimeToRepeatDays:13,repeatTimeSamples:2,acceptedOrders:7,netReceiptsCents:17600,
    supportOutcomes:1,supportMinutes:42,supportCostCents:375,
    attributedCostCents:null,netContributionCents:null,costEvidenceStatus:"unknown",
    observationWindows:[
      {startsAt:firstAt,endsAt:firstAt+30*86400000,eligible:true,repeatAfterDays:21},
      {startsAt:firstAt+86400000,endsAt:firstAt+31*86400000,eligible:true,repeatAfterDays:null},
      {startsAt:firstAt+2*86400000,endsAt:firstAt+32*86400000,eligible:true,repeatAfterDays:5},
    ],
  },{
    businessId:"other-business",cohort:"8",month:"2026-01",currency:"AUD",observationPeriodDays:30,
    observedThrough:"2026-02-11",independentOrganizations:1,distinctContacts:1,eligibleOrganizations:1,
    repeatOrganizations:0,repeatRate:0,medianTimeToRepeatDays:null,repeatTimeSamples:0,acceptedOrders:1,
    netReceiptsCents:4900,supportOutcomes:0,supportMinutes:0,supportCostCents:0,attributedCostCents:null,netContributionCents:null,costEvidenceStatus:"unknown",
    observationWindows:[{startsAt:firstAt,endsAt:firstAt+30*86400000,eligible:true,repeatAfterDays:null}],
  }]);
  expect(retentionSnapshot(firstAt+29*86400000).retentionCohorts?.find(row=>row.businessId==="fixture-business")).toMatchObject({
    observationPeriodDays:30,eligibleOrganizations:0,repeatOrganizations:0,repeatRate:null,
  });

  for(const reference of ["first-a","repeat-a","first-b","first-a-other-business","disputed-a","reversed-a","fully-refunded-first","repeat-after-full-refund"]){
    evidence.costs.set(reference,1000);
    evidence.components.set(reference,{acquisitionCents:300,feeCents:200,acquisitionRecorded:true,feeRecorded:true});
    evidence.labor.set(reference,{minutes:0,costCents:0});
  }
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toMatchObject([
    {businessId:"fixture-business",acceptedOrders:7,netReceiptsCents:17600,supportOutcomes:1,supportMinutes:42,
      supportCostCents:375,attributedCostCents:10875,netContributionCents:6725,costEvidenceStatus:"complete"},
    {businessId:"other-business",acceptedOrders:1,netReceiptsCents:4900,attributedCostCents:1500,netContributionCents:3400,costEvidenceStatus:"complete"},
  ]);
});

it("labels a current UTC month cohort and excludes future payment evidence",()=>{
  const now=Date.UTC(2026,1,20,12);
  const firstAt=Date.UTC(2026,1,10,12);
  addOrder("current-month-origin",26,firstAt,"owner@example.invalid");
  addOrder("current-month-repeat",26,firstAt+7*86400000,"finance@example.invalid");
  evidence.identities["current-month-origin"]="buyer-org-current-month";
  evidence.identities["current-month-repeat"]="buyer-org-current-month";
  addThread("current-month-origin","lead-current-month-origin","owner@example.invalid",26,"current-month-business");
  addThread("current-month-repeat","lead-current-month-repeat","finance@example.invalid",26,"current-month-business");

  addOrder("future-paid-at",26,now-60_000,"future-payment@example.invalid");
  evidence.identities["future-paid-at"]="buyer-org-future-paid-at";
  evidence.payments[2].paidAt=now+1;
  evidence.payments[2].history[0].observedAt=now+1;
  addThread("future-paid-at","lead-future-paid-at","future-payment@example.invalid",26,"current-month-business");
  addOrder("future-independence",26,now-120_000,"future-independence@example.invalid");
  evidence.identities["future-independence"]="buyer-org-future-independence";
  evidence.payments[3].independentAt=now+1;
  addThread("future-independence","lead-future-independence","future-independence@example.invalid",26,"current-month-business");

  reconcileCustomerRepeats();
  expect(retentionSnapshot(now).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"current-month-business",cohort:"26",month:"2026-02",observedThrough:"2026-02-20",
    independentOrganizations:1,acceptedOrders:2,netReceiptsCents:9800,eligibleOrganizations:0,repeatOrganizations:0,
    observationWindows:[{startsAt:firstAt,endsAt:firstAt+30*86400000,eligible:false,repeatAfterDays:7}],
  }));
});

it("keeps a reversed accepted origin in its repeat cohort at zero net receipts",()=>{
  const firstAt=Date.UTC(2026,1,2,12);
  addOrder("reversed-origin",21,firstAt,"owner@example.invalid");
  observePayment(0,"reversed",0);
  addOrder("settled-repeat",21,firstAt+5*86400000,"finance@example.invalid");
  evidence.identities["reversed-origin"]="buyer-org-reversed";
  evidence.identities["settled-repeat"]="buyer-org-reversed";
  addThread("reversed-origin","lead-reversed-origin","owner@example.invalid",21,"reversed-business");
  addThread("settled-repeat","lead-settled-repeat","finance@example.invalid",21,"reversed-business");

  reconcileCustomerRepeats();
  expect(retentionSnapshot(firstAt+40*86400000).links).toContainEqual(expect.objectContaining({
    reference:"settled-repeat",originalReference:"reversed-origin",repeatCents:4900,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"reversed-business",currency:"AUD",independentOrganizations:1,eligibleOrganizations:1,
    repeatOrganizations:1,repeatRate:1,acceptedOrders:2,netReceiptsCents:4900,
    medianTimeToRepeatDays:5,repeatTimeSamples:1,costEvidenceStatus:"unknown",netContributionCents:null,
    observationWindows:[{startsAt:firstAt,endsAt:firstAt+30*86400000,eligible:true,repeatAfterDays:5}],
  }));
});

it("keeps a disputed accepted origin in its repeat cohort at zero net receipts",()=>{
  const firstAt=Date.UTC(2026,2,2,12);
  addOrder("disputed-origin",22,firstAt,"owner@example.invalid");
  observePayment(0,"disputed",0);
  addOrder("settled-after-dispute",22,firstAt+8*86400000,"finance@example.invalid");
  evidence.identities["disputed-origin"]="buyer-org-disputed";
  evidence.identities["settled-after-dispute"]="buyer-org-disputed";
  addThread("disputed-origin","lead-disputed-origin","owner@example.invalid",22,"disputed-business");
  addThread("settled-after-dispute","lead-settled-after-dispute","finance@example.invalid",22,"disputed-business");

  reconcileCustomerRepeats();
  expect(retentionSnapshot(firstAt+40*86400000).links).toContainEqual(expect.objectContaining({
    reference:"settled-after-dispute",originalReference:"disputed-origin",repeatCents:4900,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"disputed-business",currency:"AUD",independentOrganizations:1,eligibleOrganizations:1,
    repeatOrganizations:1,repeatRate:1,acceptedOrders:2,netReceiptsCents:4900,
    medianTimeToRepeatDays:8,repeatTimeSamples:1,costEvidenceStatus:"unknown",netContributionCents:null,
    observationWindows:[{startsAt:firstAt,endsAt:firstAt+30*86400000,eligible:true,repeatAfterDays:8}],
  }));
});

it("does not count a partial or unpaid first order as a repeat origin",()=>{
  const firstAt=Date.UTC(2026,3,2,12);
  addOrder("partial-origin",23,firstAt,"owner@example.invalid","held");
  observePayment(0,"partial",1000);
  addOrder("settled-after-partial",23,firstAt+4*86400000,"finance@example.invalid");
  evidence.identities["partial-origin"]="buyer-org-partial";
  evidence.identities["settled-after-partial"]="buyer-org-partial";
  addThread("partial-origin","lead-partial-origin","owner@example.invalid",23,"partial-business");
  addThread("settled-after-partial","lead-settled-after-partial","finance@example.invalid",23,"partial-business");

  reconcileCustomerRepeats();
  expect(retentionSnapshot(firstAt+40*86400000).links).toEqual([]);
  expect(retentionSnapshot(firstAt+40*86400000).orderCohorts).toContainEqual(expect.objectContaining({
    businessId:"partial-business",currency:"AUD",paidBuyers:1,repeatBuyers:0,deliveredOrders:1,netCents:4900,repeatCents:0,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"partial-business",currency:"AUD",independentOrganizations:1,eligibleOrganizations:1,
    repeatOrganizations:0,repeatRate:0,acceptedOrders:1,netReceiptsCents:4900,medianTimeToRepeatDays:null,
  }));
});

it("withholds repeat credit until a partially paid repeat fully settles",()=>{
  const firstAt=Date.UTC(2026,4,2,12);
  addOrder("settled-origin",24,firstAt,"owner@example.invalid");
  addOrder("partial-repeat",24,firstAt+6*86400000,"finance@example.invalid","held");
  observePayment(1,"partial",1000);
  evidence.identities["settled-origin"]="buyer-org-partial-repeat";
  evidence.identities["partial-repeat"]="buyer-org-partial-repeat";
  addThread("settled-origin","lead-settled-origin","owner@example.invalid",24,"partial-repeat-business");
  addThread("partial-repeat","lead-partial-repeat","finance@example.invalid",24,"partial-repeat-business");

  reconcileCustomerRepeats();
  expect(retentionSnapshot(firstAt+40*86400000).links).toContainEqual(expect.objectContaining({
    reference:"partial-repeat",originalReference:"settled-origin",repeatCents:0,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).orderCohorts).toContainEqual(expect.objectContaining({
    businessId:"partial-repeat-business",currency:"AUD",paidBuyers:1,repeatBuyers:0,
    deliveredOrders:1,netCents:4900,repeatCents:0,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"partial-repeat-business",currency:"AUD",eligibleOrganizations:1,repeatOrganizations:0,
    repeatRate:0,acceptedOrders:1,netReceiptsCents:4900,medianTimeToRepeatDays:null,
  }));

  observePayment(1,"settled",4900);
  reconcileCustomerRepeats();
  expect(retentionSnapshot(firstAt+40*86400000).links).toContainEqual(expect.objectContaining({
    reference:"partial-repeat",originalReference:"settled-origin",repeatCents:4900,
  }));
  expect(retentionSnapshot(firstAt+40*86400000).retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"partial-repeat-business",currency:"AUD",eligibleOrganizations:1,repeatOrganizations:1,
    repeatRate:1,acceptedOrders:2,netReceiptsCents:9800,medianTimeToRepeatDays:6,
  }));
});

it("withholds settled repeat credit during review and restores it after review clears",()=>{
  const firstAt=Date.UTC(2026,5,2,12);
  addOrder("review-origin",25,firstAt,"owner@example.invalid");
  addOrder("review-repeat",25,firstAt+9*86400000,"finance@example.invalid");
  evidence.identities["review-origin"]="buyer-org-review";
  evidence.identities["review-repeat"]="buyer-org-review";
  evidence.orders[1].review=true;
  addThread("review-origin","lead-review-origin","owner@example.invalid",25,"review-business");
  addThread("review-repeat","lead-review-repeat","finance@example.invalid",25,"review-business");

  reconcileCustomerRepeats();
  const held=retentionSnapshot(firstAt+40*86400000);
  expect(held.links).toContainEqual(expect.objectContaining({
    reference:"review-repeat",originalReference:"review-origin",repeatCents:0,
  }));
  expect(held.retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"review-business",currency:"AUD",eligibleOrganizations:1,repeatOrganizations:0,
    repeatRate:0,acceptedOrders:1,netReceiptsCents:4900,
  }));

  evidence.orders[1].review=false;
  const cleared=retentionSnapshot(firstAt+40*86400000);
  expect(cleared.links).toContainEqual(expect.objectContaining({
    reference:"review-repeat",originalReference:"review-origin",repeatCents:4900,
  }));
  expect(cleared.retentionCohorts).toContainEqual(expect.objectContaining({
    businessId:"review-business",currency:"AUD",eligibleOrganizations:1,repeatOrganizations:1,
    repeatRate:1,acceptedOrders:2,netReceiptsCents:9800,
  }));
});
