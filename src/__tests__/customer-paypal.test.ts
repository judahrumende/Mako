import {matchCustomerBankEvidence,readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {recordProposalCapacity,initializeProposal,latestProposal,reviseServiceProposal} from "../commerce/service-proposals.js";
import {serviceQuoteSchema,serviceQuote} from "../commerce/service-quotes.js";
import {issueServiceOrder} from "../commerce/service-orders.js";
import {startCustomerCheckout,reconcileCustomerCheckout,activeCustomerSettlement} from "../commerce/customer-checkout.js";
import * as mandate from "../commerce/commercial-mandate.js";
import {activeCommercialTerm} from "./fixtures/commercial-term-fixture.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"customer-checkout-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_DELIVERY_ORIGIN","https://buyer.example.invalid");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_KEY","sk_test_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ACCOUNT","acct_fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_STRIPE_ABN","51824753556");
  vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  vi.spyOn(mandate,"commercialMandate").mockReturnValue(activeCommercialTerm());
  selectServices(["csv-cleanup"],0,catalogueRevision,true);
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  recordProposalCapacity({serviceId:"csv-cleanup",minutes:20,hourlyCents:6000,otherCents:200,
    availableMinutes:40,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Measured fixture",approved:true});
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(home,{recursive:true,force:true});});

function order(currency:"AUD"|"USD"="AUD"){
  withSales(db=>db.transaction(()=>{
    demandStore(db);serviceQuoteSchema(db);
    const now=Date.now(),expires=now+3600000,quote=serviceQuote("csv-cleanup",expires);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (2,'test','AU','inbound',?,60,1,'csv-cleanup')").run(now-9000);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('buyer','test','https://example.invalid','evidence',?,'qualified','buyer@example.invalid',?)").run(now-9000,now-8000);
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('buyer',2)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,kind) VALUES ('draft','buyer',?,?,'draft',?,'quote')").run(quote.subject,quote.body,now-7000);
    db.prepare("INSERT INTO service_quotes VALUES ('draft',2,'csv-cleanup',?,?)").run(quote.priceCents,expires);
    initializeProposal(db,"draft","buyer",2,"csv-cleanup",expires);
  })());
  if(currency==="USD"){
    const result=reviseServiceProposal({messageId:"draft",currency:"USD",priceCents:250000,turnaroundHours:48,approved:true});
    if(result.blocked)throw Error(result.reason);
  }
  withSales(db=>db.transaction(()=>{
    const p=latestProposal(db,"draft")!;
    db.prepare("UPDATE sales_messages SET state='sent',sentAt=? WHERE id='draft'").run(Date.now()-3000);
    db.prepare("INSERT INTO sales_replies VALUES ('reply','buyer','buyer@example.invalid',?,?)").run(p.acceptance,Date.now()-1000);
  })());
  return issueServiceOrder({leadId:"buyer",replyId:"reply",experimentId:2,serviceId:"csv-cleanup",
    input:"city,total\nPerth,10",approved:true,inputApproved:true}).reference;
}



it("verifies PayPal capture, separate settlement, refund and lost acknowledgement",async()=>{
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_CLIENT","fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_SECRET","fixture");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_MERCHANT","MERCHANT123456");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_ABN","51824753556");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_MODE","live");
  vi.stubEnv("ARCHIPELAGO_CUSTOMER_PAYPAL_LIVE","1");
  const reference=order();let created:any,lose=true,settled=false,refunded=false,captures=0,wrong=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string,options?:RequestInit)=>{
    const u=new URL(url),reply=(v:unknown)=>new Response(JSON.stringify(v));
    if(u.pathname==="/v1/oauth2/token")return reply({access_token:"fixture"});
    if(u.pathname==="/v1/reporting/transactions")return reply({account_number:wrong?"OTHER":"MERCHANT123456",
      transaction_details:settled?[{transaction_info:{transaction_id:"CAPTURE1234567",transaction_status:"S",
        invoice_id:reference,transaction_amount:{currency_code:"AUD",value:"49.00"}}}]:[]});
    if(u.pathname==="/v2/checkout/orders" && options?.method==="POST"){
      const body=JSON.parse(String(options.body));
      created??={id:"ORDER123456789",status:"CREATED",purchase_units:body.purchase_units,
        links:[{rel:"approve",href:"https://www.paypal.com/checkoutnow?token=ORDER123456789"}]};
      if(lose){lose=false;throw Error("lost acknowledgement");}return reply(created);
    }
    if(u.pathname.endsWith("/capture")){captures++;created.status="COMPLETED";created.purchase_units[0].payments={captures:[{id:"CAPTURE1234567"}]};throw Error("capture acknowledgement lost");}
    if(u.pathname.includes("/checkout/orders/"))return reply(created);
    if(u.pathname.includes("/payments/refunds/"))return reply({id:"REFUND12345678",status:"COMPLETED",
      amount:{currency_code:"AUD",value:"10.00"},links:[{rel:"up",href:"https://api-m.paypal.com/v2/payments/captures/CAPTURE1234567"}]});
    if(u.pathname.includes("/payments/captures/"))return reply({id:"CAPTURE1234567",status:refunded?"PARTIALLY_REFUNDED":"COMPLETED",
      amount:{currency_code:"AUD",value:"49.00"},create_time:new Date().toISOString()});
    throw Error("Unexpected request");
  }));
  await expect(startCustomerCheckout({reference,provider:"paypal",approved:false})).rejects.toThrow();
  await expect(startCustomerCheckout({reference,provider:"paypal",approved:true})).rejects.toThrow();
  await startCustomerCheckout({reference,provider:"paypal",approved:true});
  created.status="APPROVED";created.payer={email_address:"buyer@example.invalid"};
  created.payer.email_address="other@example.invalid";
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  expect(captures).toBe(0);
  created.payer.email_address="buyer@example.invalid";
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  expect((await reconcileCustomerCheckout(reference)).state).toBe("held");
  expect(activeCustomerSettlement(reference)).toBeNull();
  settled=true;expect((await reconcileCustomerCheckout(reference)).state).toBe("settled");
  expect(captures).toBe(1);
  refunded=true;created.purchase_units[0].payments.refunds=[{id:"REFUND12345678"}];
  await reconcileCustomerCheckout(reference);await reconcileCustomerCheckout(reference);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,state:"refunded",refundedCents:1000,netCents:3900}]);
  expect(activeCustomerSettlement(reference)).toBeNull();
  const match={reference,paymentId:"CAPTURE1234567",statementId:"BANK-PAYPAL",sellerAbn:"51824753556",approved:true};
  expect(()=>matchCustomerBankEvidence(match)).toThrow();
  withFinance(f=>f.confirm({reference,agent:"chief-of-staff",statementId:match.statementId,amountCents:4900,receivedAt:Date.now()}));
  matchCustomerBankEvidence(match);matchCustomerBankEvidence(match);
  expect(readCustomerPaymentLedger().payments).toMatchObject([{reference,provider:"paypal",bankStatementId:"BANK-PAYPAL",netCents:3900}]);
  wrong=true;
  await expect(reconcileCustomerCheckout(reference)).rejects.toThrow();
  expect(activeCustomerSettlement(reference)).toBeNull();
});
