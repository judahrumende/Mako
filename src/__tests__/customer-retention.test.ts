import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileCustomerRepeats,retentionSnapshot} from "../commerce/customer-retention.js";
import type {CustomerPayment} from "../commerce/customer-payment-ledger.js";

const evidence=vi.hoisted(()=>({
  orders:[] as Array<{reference:string;experimentId:number;serviceId:string;issuedAt:number;accepted:boolean;
    review:boolean;transmittedAt:number;priceCents:number;currency:string}>,
  bindings:{} as Record<string,{business:string;buyer:string;seller:{abn:string}}>,
  identities:{} as Record<string,string|null>,
  payments:[] as Array<Pick<CustomerPayment,"reference"|"business"|"cohort"|"sellerAbn"|"currency"|
    "amountCents"|"netCents"|"independentAt"|"state"|"history"|"paidAt">>
}));
vi.mock("../commerce/service-orders.js",()=>({serviceOrders:()=>evidence.orders}));
vi.mock("../commerce/customer-checkout.js",()=>({customerAcceptedBinding:(ref:string)=>evidence.bindings[ref]??null}));
vi.mock("../commerce/customer-independence.js",()=>({readCustomerIdentity:(ref:string)=>evidence.identities[ref]??null}));
vi.mock("../commerce/customer-payment-ledger.js",()=>({readCustomerPaymentLedger:()=>({payments:evidence.payments})}));
vi.mock("../commerce/service-mandate.js",()=>({approvedServiceIds:()=>[]}));

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"customer-repeat-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  evidence.orders=[];
  evidence.bindings={};
  evidence.identities={};
  evidence.payments=[];
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

function addOrder(reference:string,experimentId:number,issuedAt:number,buyer="buyer@example.invalid",
  state:"settled"|"held"="settled"){
  evidence.orders.push({reference,experimentId,issuedAt,serviceId:"csv-cleanup",accepted:true,
    review:false,transmittedAt:issuedAt+1,priceCents:4900,currency:"AUD"});
  evidence.bindings[reference]={business:"Fixture",buyer,seller:{abn:"51824753556"}};
  evidence.identities[reference]="independent-buyer:"+buyer.toLowerCase();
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

it("links a later order to its original cohort and counts only independently settled net revenue",()=>{
  addOrder("original",7,100);
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toEqual([]);
  addOrder("repeat",12,200,"buyer@example.invalid","held");
  addOrder("other-recipient",15,300,"other@example.invalid");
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
