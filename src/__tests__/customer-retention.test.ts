import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileCustomerRepeats,retentionSnapshot} from "../commerce/customer-retention.js";

const evidence=vi.hoisted(()=>({
  orders:[] as Array<{reference:string;experimentId:number;serviceId:string;issuedAt:number;accepted:boolean;
    review:boolean;transmittedAt:number;priceCents:number;currency:string}>,
  bindings:{} as Record<string,{business:string;buyer:string;seller:{abn:string}}>,
  identities:{} as Record<string,string|null>,
  payments:[] as Array<{reference:string;business:string;cohort:string;sellerAbn:string;currency:string;
    amountCents:number;netCents:number;independentAt:number|null;state:string}>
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

function addOrder(reference:string,experimentId:number,issuedAt:number,buyer="buyer@example.invalid"){
  evidence.orders.push({reference,experimentId,issuedAt,serviceId:"csv-cleanup",accepted:true,
    review:false,transmittedAt:issuedAt+1,priceCents:4900,currency:"AUD"});
  evidence.bindings[reference]={business:"Fixture",buyer,seller:{abn:"51824753556"}};
  evidence.identities[reference]="independent-buyer";
  evidence.payments.push({reference,business:"Fixture",cohort:String(experimentId),sellerAbn:"51824753556",
    currency:"AUD",amountCents:4900,netCents:4900,independentAt:10,state:"settled"});
}

it("links a later order to its original cohort and counts only independently settled net revenue",()=>{
  addOrder("original",7,100);
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toEqual([]);
  addOrder("repeat",12,200);
  addOrder("other-recipient",15,300,"other@example.invalid");
  evidence.payments[1].state="held";
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toEqual([{reference:"repeat",originalReference:"original",cohort:"7",
    repeatCents:0,currency:"AUD"}]);
  evidence.payments[1].state="settled";
  evidence.payments[1].independentAt=null;
  expect(retentionSnapshot().links[0].repeatCents).toBe(0);
  evidence.payments[1].independentAt=20;
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links[0].repeatCents).toBe(4900);
  evidence.payments[1].state="refunded";
  evidence.payments[1].netCents=2900;
  expect(retentionSnapshot().links[0].repeatCents).toBe(2900);
  evidence.payments[1].state="reversed";
  expect(retentionSnapshot().links[0].repeatCents).toBe(0);
  reconcileCustomerRepeats();
  expect(retentionSnapshot().links).toHaveLength(1);
});
