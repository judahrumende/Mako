import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {retentionSnapshot} from "../commerce/customer-retention.js";

const fixture=vi.hoisted(()=>({
  orders:[] as Array<Record<string,unknown>>,
  bindings:{} as Record<string,Record<string,unknown>>,
  identities:{} as Record<string,string|null>,
  payments:[] as Array<Record<string,unknown>>,
  tables:new Set(["service_orders","business_copies"])
}));

vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>fixture.orders}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(reference:string)=>fixture.bindings[reference]??null}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(reference:string)=>fixture.identities[reference]??null}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:fixture.payments})}));
vi.mock("../commerce/service-mandate.js",()=>({approvedServiceIds:()=>["csv-cleanup"]}));
vi.mock("../commerce/introduction-seller.js",()=>({introductionRouteForCopy:()=>undefined}));
vi.mock("../sales-store.js",()=>({
  readSales:(read:(db:unknown)=>unknown)=>read({prepare:(sql:string)=>({
    get:(...args:unknown[])=>{
      if(sql.includes("sqlite_schema"))return fixture.tables.has(String(args[0]))?{present:1}:undefined;
      if(sql.includes("FROM service_orders o JOIN sales_messages")){
        const reference=String(args[0]),binding=fixture.bindings[reference];
        if(!binding)return undefined;
        return {account:"fixture",threadId:"thread-"+reference,buyer:binding.buyer,businessId:binding.business};
      }
      return undefined;
    },
    all:()=>[]
  })}),
  withSales:()=>{throw new Error("retention snapshot must remain read-only");}
}));

const day=86400000;
const at=(month:number,dayOfMonth:number)=>Date.UTC(2026,month-1,dayOfMonth,12);
let now=at(1,1);

beforeEach(()=>{
  fixture.orders=[];fixture.bindings={};fixture.identities={};fixture.payments=[];
  fixture.tables=new Set(["service_orders","business_copies"]);
  now=at(1,1);
});
afterEach(()=>vi.restoreAllMocks());

function addOrder(input:{reference:string;identity:string;buyer:string;issuedAt:number;experimentId?:number;
  currency?:"AUD"|"USD";state?:"settled"|"held"|"disputed"|"partial"|"unverified"|"refunded"|"reversed";netCents?:number;
  accepted?:boolean;review?:boolean}){
  const experimentId=input.experimentId??7,priceCents=4900,state=input.state??"settled",currency=input.currency??"AUD";
  fixture.orders.push({reference:input.reference,experimentId,serviceId:"csv-cleanup",issuedAt:input.issuedAt,
    accepted:input.accepted??true,recordedAcceptance:input.accepted??true,buyerAcceptance:null,
    review:input.review??false,transmittedAt:input.issuedAt+day,priceCents,currency});
  fixture.bindings[input.reference]={business:"fixture-business",buyer:input.buyer,
    currency,seller:{abn:"51824753556",name:"Synthetic seller",contact:"owner@example.invalid"}};
  fixture.identities[input.reference]=input.identity;
  const netCents=input.netCents??(state==="settled"?priceCents:0);
  fixture.payments.push({reference:input.reference,business:"fixture-business",cohort:String(experimentId),
    sellerAbn:"51824753556",currency,amountCents:priceCents,netCents,
    independentAt:10,paidAt:input.issuedAt,observedAt:input.issuedAt,timePrecision:"instant",state,
    provider:"fixture",paymentId:"payment-"+input.reference,bankStatementId:null,refundedCents:priceCents-netCents,
    reversedCents:0,feeCents:null,city:null,
    history:[{observedAt:input.issuedAt,state:state==="refunded"||state==="reversed"||state==="disputed"||state==="partial"?"settled":state,netCents:priceCents},
      ...(state!=="settled"?[{observedAt:input.issuedAt+day,state,netCents}]:[])]});
}

function observe(index:number,state:"settled"|"refunded"|"reversed",netCents:number){
  const payment=fixture.payments[index];
  payment.state=state;payment.netCents=netCents;
  (payment.history as Array<Record<string,unknown>>).push({observedAt:now,state,netCents});
}

it("counts identity retention across periods once, keeps contacts separate, and nets reversals",()=>{
  addOrder({reference:"a-first",identity:"synthetic-identity-a",buyer:"a-one@example.invalid",issuedAt:at(1,1)});
  addOrder({reference:"b-first",identity:"synthetic-identity-b",buyer:"b@example.invalid",issuedAt:at(1,2)});
  addOrder({reference:"a-repeat",identity:"synthetic-identity-a",buyer:"a-two@example.invalid",issuedAt:at(2,1),experimentId:12});
  addOrder({reference:"a-repeat-2",identity:"synthetic-identity-a",buyer:"a-two@example.invalid",issuedAt:at(2,5),experimentId:12});
  addOrder({reference:"a-repeat-3",identity:"synthetic-identity-a",buyer:"a-two@example.invalid",issuedAt:at(3,1),experimentId:13});
  observe(2,"refunded",2500);
  fixture.orders.push({...fixture.orders[2]});

  const first=retentionSnapshot() as ReturnType<typeof retentionSnapshot> & {retentionCohorts?:Array<Record<string,unknown>>};
  expect(first.retentionCohorts).toEqual([expect.objectContaining({
    businessId:"fixture-business",cohort:"7",currency:"AUD",cohortMonth:"2026-01",
    identityBasis:"owner-verified-identity-key",
    eligibleIdentities:2,retentionDenominator:2,repeatIdentities:1,repeatOrders:3,repeatRate:0.5,
    meanDaysToRepeat:31,organizationCount:null,organizationCountStatus:"unknown",
    buyerContacts:3,netCents:22100,repeatCents:12300,costCents:null,costStatus:"unknown",
    contributionCents:null,contributionStatus:"unknown",
    periods:[
      expect.objectContaining({month:"2026-01",repeatIdentities:0,repeatOrders:0,repeatCents:0,repeatRate:0}),
      expect.objectContaining({month:"2026-02",repeatIdentities:1,repeatOrders:2,repeatCents:7400,repeatRate:0.5}),
      expect.objectContaining({month:"2026-03",repeatIdentities:1,repeatOrders:1,repeatCents:4900,repeatRate:0.5})
    ]
  })]);
  expect(first.orderCohorts).toEqual([expect.objectContaining({paidBuyers:2,repeatBuyers:1,deliveredOrders:5,
    netCents:22100,repeatCents:12300})]);
  expect(retentionSnapshot()).toEqual(first);

  now=at(3,1);observe(2,"reversed",0);
  const reversed=retentionSnapshot() as ReturnType<typeof retentionSnapshot> & {retentionCohorts?:Array<Record<string,unknown>>};
  expect(reversed.retentionCohorts).toEqual([expect.objectContaining({
    eligibleIdentities:2,retentionDenominator:2,repeatIdentities:1,repeatOrders:2,repeatRate:0.5,
    netCents:19600,repeatCents:9800,organizationCount:null,costStatus:"unknown",contributionStatus:"unknown"
  })]);
});

it("removes a fully reversed sole repeat from retained identity counts",()=>{
  addOrder({reference:"first",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(1,1)});
  addOrder({reference:"repeat",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(2,1),experimentId:12});
  observe(1,"reversed",0);

  const result=retentionSnapshot() as ReturnType<typeof retentionSnapshot> & {retentionCohorts?:Array<Record<string,unknown>>};
  expect(result.retentionCohorts).toEqual([expect.objectContaining({
    eligibleIdentities:1,repeatIdentities:0,repeatOrders:0,repeatRate:0,netCents:4900,repeatCents:0
  })]);
});

it("keeps cross-currency repeat amounts separate and marks cohort-currency totals unknown",()=>{
  addOrder({reference:"aud-first",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(1,1)});
  addOrder({reference:"usd-repeat",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(2,1),
    experimentId:12,currency:"USD"});

  const result=retentionSnapshot() as ReturnType<typeof retentionSnapshot> & {retentionCohorts?:Array<Record<string,unknown>>};
  expect(result.retentionCohorts).toEqual([expect.objectContaining({
    currency:"AUD",eligibleIdentities:1,repeatIdentities:1,repeatOrders:1,repeatRate:1,
    netCents:null,netCentsStatus:"unknown",repeatCents:null,repeatCentsStatus:"unknown",
    netAmountsByCurrency:[{currency:"AUD",cents:4900},{currency:"USD",cents:4900}],
    repeatAmountsByCurrency:[{currency:"USD",cents:4900}],
    periods:[expect.objectContaining({month:"2026-01",repeatCents:0,repeatCentsStatus:"known"}),
      expect.objectContaining({month:"2026-02",repeatCents:null,repeatCentsStatus:"unknown",
        repeatAmountsByCurrency:[{currency:"USD",cents:4900}]})]
  })]);
});

it("does not treat a reversed first order as a paid denominator or repeat anchor",()=>{
  addOrder({reference:"a-reversed-first",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(1,1)});
  observe(0,"reversed",0);
  addOrder({reference:"a-later-paid",identity:"synthetic-identity-a",buyer:"a@example.invalid",issuedAt:at(2,1),experimentId:12});
  addOrder({reference:"unaccepted",identity:"synthetic-identity-b",buyer:"b@example.invalid",issuedAt:at(2,2),accepted:false});
  addOrder({reference:"held",identity:"synthetic-identity-c",buyer:"c@example.invalid",issuedAt:at(2,3),state:"held"});
  addOrder({reference:"review",identity:"synthetic-identity-d",buyer:"d@example.invalid",issuedAt:at(2,4),review:true});
  addOrder({reference:"disputed",identity:"synthetic-identity-e",buyer:"e@example.invalid",issuedAt:at(2,5),state:"disputed"});
  addOrder({reference:"partial",identity:"synthetic-identity-f",buyer:"f@example.invalid",issuedAt:at(2,6),state:"partial",netCents:1000});

  const result=retentionSnapshot() as ReturnType<typeof retentionSnapshot> & {retentionCohorts?:Array<Record<string,unknown>>};
  expect(result.retentionCohorts).toEqual([expect.objectContaining({
    businessId:"fixture-business",cohort:"12",cohortMonth:"2026-02",eligibleIdentities:1,
    retentionDenominator:1,repeatIdentities:0,repeatOrders:0,repeatRate:0,netCents:4900
  })]);
  expect(result.orderCohorts).toEqual([expect.objectContaining({businessId:"fixture-business",cohort:"12",
    paidBuyers:1,repeatBuyers:0,deliveredOrders:1,netCents:4900,repeatCents:0})]);
});
