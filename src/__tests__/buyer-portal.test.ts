import { afterEach,beforeEach,it,expect,vi } from "vitest";
import {createHash} from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFinance } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { serviceQuoteSchema, serviceQuote } from "../commerce/service-quotes.js";
import { selectServices,catalogueRevision,recordServiceCost,recordServiceCostComponent,recordServiceLabor } from "../commerce/service-mandate.js";
import { issueServiceOrder,serviceInvoice,serviceOrders,confirmServicePayment,reverseServicePayment,
  downloadServiceOrder,previewServiceOrder,fulfilServiceOrders,acceptServiceDelivery } from "../commerce/service-orders.js";

import { acceptBuyerDelivery,buyerStatus } from "../commerce/buyer-portal.js";
import { createDeliveryServer } from "../dashboard/service-delivery.js";
import { createDashboardServer } from "../dashboard/server.js";
import { salesOrderHistory } from "../sales.js";
import type { Server } from "node:http";
vi.mock("../dashboard/dashboard-runtime.js",()=>({startDashboardRuntime:()=>{}}));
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


async function listen(server:Server){
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address(); if(!address || typeof address==="string")throw Error("No listener");
  return "http://127.0.0.1:"+address.port;
}
async function stop(server:Server){
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
}
it("keeps supplier checkout unavailable on the Buyer listener",async()=>{
  const server=createDeliveryServer("https://buyer.example.invalid");
  const base=await listen(server);
  const payments=withFinance(finance=>finance.orderPayments("chief-of-staff"));
  try{
    expect((await fetch(base+"/supplier-report")).status).toBe(404);
    const attempt=await fetch(base+"/supplier-report/checkout",{
      method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},
      body:JSON.stringify({requestId:"buyer-order-621",accepted:true,before:"sku,unit_price\\nSKU-1,1.00",after:"sku,unit_price\\nSKU-1,1.25"})
    });
    expect(attempt.status).toBe(404);
    expect(serviceOrders()).toEqual([]);
    expect(salesOrderHistory()).toEqual([]);
    expect(withFinance(finance=>finance.orderPayments("chief-of-staff"))).toEqual(payments);
  }finally{await stop(server);}
});

it("keeps buyer status private and permits safe retrieval after settlement",async()=>{
  const {reference,token}=issueServiceOrder(request);
  const server=createDeliveryServer("https://buyer.example.invalid");
  const base=await listen(server);
  const post=(path:string,body:object,origin="https://buyer.example.invalid")=>fetch(base+path,{
    method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)
  });
  try{
    expect((await fetch(base+"/order")).status).toBe(200);
    expect((await post("/order/status",{token},"https://other.example.invalid")).status).toBe(404);
    expect((await post("/order/status",{token:token.slice(0,-1)+"!"})).status).toBe(404);
    const status=await (await post("/order/status",{token})).json();
    expect(status).toMatchObject({payment:"unpaid",availability:"pending",correction:"none",acceptance:"pending"});
    expect(JSON.stringify(status)).not.toContain("Perth");
    confirmServicePayment(settle(reference)); fulfilServiceOrders();
    expect((await (await post("/order/status",{token})).json()).availability).toBe("available");
    expect((await post("/download",{token})).status).toBe(200);
    expect((await post("/download",{token})).status).toBe(200);
    const stamp=serviceOrders()[0].transmittedAt;
    expect(stamp).toEqual(expect.any(Number));
    expect(serviceOrders()[0].transmittedAt).toBe(stamp);
    reverseServicePayment({reference,approved:true,reason:"Fixture reversal"});
    expect((await post("/download",{token})).status).toBe(404);
    expect((await (await post("/order/status",{token})).json()).availability).toBe("suspended");
  }finally{await stop(server);}
});

it("records explicit buyer acceptance once and retains it as historical evidence after reversal",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference)); fulfilServiceOrders();
  expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:null,recordedAcceptance:false,accepted:false});
  downloadServiceOrder(token).complete();
  expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:null,recordedAcceptance:false,accepted:false});
  acceptBuyerDelivery(token,1);
  const acceptance=serviceOrders()[0].buyerAcceptance;
  expect(acceptance).toEqual({version:1,at:expect.any(Number)});
  expect(serviceOrders()[0]).toMatchObject({recordedAcceptance:false,accepted:true});
  acceptBuyerDelivery(token,1);
  expect(serviceOrders()[0].buyerAcceptance).toEqual(acceptance);
  reverseServicePayment({reference,approved:true,reason:"Fixture reversal"});
  expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:acceptance,recordedAcceptance:false,accepted:false,reversed:true});
});

it("distinguishes separately recorded acceptance from a buyer portal response",()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference)); fulfilServiceOrders();
  downloadServiceOrder(token).complete();
  recordServiceCost(reference,0,"Fixture delivery cost evidence");
  recordServiceCostComponent({reference,category:"acquisition",cents:0,sourceId:"ACQ-BUYER-1",evidence:"Owner confirmed direct fixture referral; no paid acquisition",approved:true});
  recordServiceCostComponent({reference,category:"fee",cents:0,sourceId:"FEE-BUYER-1",evidence:"Owner matched synthetic bank transfer; no processor fee",approved:true});
  recordServiceLabor({reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-BUYER",evidence:"Owner confirmed no direct labor was required",approved:true});
  acceptServiceDelivery({reference,evidence:"Buyer confirmed the delivered file separately",approved:true});
  expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:null,recordedAcceptance:true,accepted:true});
  reverseServicePayment({reference,approved:true,reason:"Fixture reversal"});
  expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:null,recordedAcceptance:true,accepted:false,reversed:true});
});

it("reviews a correction once, preserves the original and rechecks Business and settlement",async()=>{
  const {reference,token}=issueServiceOrder(request);
  const originalInvoice=serviceInvoice(reference);
  confirmServicePayment(settle(reference)); fulfilServiceOrders();
  const originalGeneration=serviceOrders()[0].generation!;
  expect(originalGeneration.contract).toMatchObject({serviceId:"csv-cleanup",output:{schema:"service-delivery-v1",
    requiredFields:["filename","mime","content"],verifiedBy:"verifyService"},deadline:null,
    limits:{currency:"AUD",acceptedPriceCents:4900,maxDeliverables:1,maxInputBytes:65536,maxOutputBytes:262144,
      proposalCapacityRevision:null,proposalMinutes:null,providerSpendReservedCents:0},
    executor:{kind:"local-service-catalog",serviceId:"csv-cleanup",catalogueRevision:expect.any(String)}});
  const server=createDeliveryServer("https://buyer.example.invalid");
  const ownerServer=createDashboardServer();
  const base=await listen(server),owner=await listen(ownerServer);
  const post=(url:string,body:object,origin:string)=>fetch(url,{method:"POST",headers:{"content-type":"application/json",origin},body:JSON.stringify(body)});
  const buyer=(path:string,body:object)=>post(base+path,{token,...body},"https://buyer.example.invalid");
  const review=(body:object)=>post(owner+"/api/commercial-operation/buyer-corrections",body,owner);
  try{
    const original=await (await buyer("/download",{})).text();
    acceptBuyerDelivery(token,1);
    expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:{version:1,at:expect.any(Number)},accepted:true});
    const key="request-0000000001";
    expect((await buyer("/order/correction",{key,message:"Please correct the Sydney value."})).status).toBe(200);
    expect((await buyer("/order/correction",{key,message:"Please correct the Sydney value."})).status).toBe(200);
    expect((await buyer("/order/correction",{key,message:"Different request"})).status).toBe(404);
    const queue=await (await fetch(owner+"/api/commercial-operation/buyer-corrections")).json();
    const id=queue.requests[0].id;
    const correction={reference,business:2,id,approved:true,input:"city,total\nPerth,10\nSydney,9",evidence:"Verified buyer-authorised correction against agreed CSV scope"};
    expect((await review({...correction,business:3})).status).toBe(409);
    expect((await review({...correction,approved:false})).status).toBe(409);
    const invalid={...correction,input:"city,total\nPerth"};
    expect((await review(invalid)).status).toBe(409);
    const heldGeneration=serviceOrders()[0].generation!;
    expect(heldGeneration).toMatchObject({jobId:originalGeneration.jobId,state:"needs_review",attemptCount:2,
      contractHash:originalGeneration.contractHash,
      attempts:[{number:1,state:"verified"},{number:2,version:2,correctionId:id,state:"failed",
        failureCode:"correction_verification_failed",failureReason:"Use unique headers and consistent column counts."}]});
    const heldStatus=buyerStatus(token);
    expect(heldStatus).toMatchObject({processing:"review",generation:{jobId:originalGeneration.jobId,state:"needs_review",
      contractHash:originalGeneration.contractHash,acceptedInputHash:originalGeneration.acceptedInputHash,
      artifactChecksum:originalGeneration.artifactChecksum}});
    expect(JSON.stringify(heldStatus)).not.toContain("Use unique headers");
    expect(JSON.stringify(heldStatus)).not.toContain("Perth");
    expect((await review(correction)).status).toBe(200);
    const correctedGeneration=serviceOrders()[0].generation!;
    expect(correctedGeneration.jobId).toBe(originalGeneration.jobId);
    expect(correctedGeneration).toMatchObject({state:"verified",attemptCount:3,contractHash:originalGeneration.contractHash,
      acceptedInputHash:originalGeneration.acceptedInputHash,
      attempts:[{number:1,version:1,state:"verified"},{number:2,version:2,correctionId:id,state:"failed"},
        {number:3,version:2,correctionId:id,state:"verified",
        contractHash:originalGeneration.contractHash,
        acceptedInputHash:createHash("sha256").update(correction.input).digest("hex"),artifactChecksum:expect.any(String)}]});
    expect(buyerStatus(token).generation).toMatchObject({jobId:originalGeneration.jobId,state:"verified",
      contractHash:originalGeneration.contractHash,acceptedInputHash:createHash("sha256").update(correction.input).digest("hex"),
      artifactChecksum:expect.any(String)});
    expect(serviceInvoice(reference)).toEqual(originalInvoice);
    expect(serviceOrders()).toHaveLength(1);
    expect(serviceOrders()[0]).toMatchObject({reference,serviceId:"csv-cleanup",priceCents:4900,paid:true,reversed:false});
    expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:null,recordedAcceptance:false,accepted:false});
    expect((await review(correction)).status).toBe(200);
    expect(serviceOrders()[0].generation).toMatchObject({jobId:originalGeneration.jobId,attemptCount:3});
    expect((await buyer("/order/accept",{version:2})).status).toBe(404);
    const interrupted=createDeliveryServer("https://buyer.example.invalid");
    interrupted.once("request",req=>req.once("end",()=>req.socket.destroy()));
    const interruptedBase=await listen(interrupted);
    try{
      await expect(post(interruptedBase+"/download",{token},"https://buyer.example.invalid")).rejects.toThrow();
    }finally{await stop(interrupted);}
    expect((await buyer("/order/accept",{version:2})).status).toBe(404);
    const revised=await (await buyer("/download",{})).text();
    expect(revised).not.toBe(original);
    expect(revised).toContain("Sydney");
    expect((await buyer("/order/accept",{version:2})).status).toBe(200);
    expect((await (await buyer("/order/status",{})).json()).acceptance).toBe("accepted");
    const acceptance=serviceOrders()[0].buyerAcceptance;
    expect(acceptance).toEqual({version:2,at:expect.any(Number)});
    expect((await buyer("/order/accept",{version:2})).status).toBe(200);
    expect(serviceOrders()[0].buyerAcceptance).toEqual(acceptance);
    reverseServicePayment({reference,approved:true,reason:"Fixture reversal"});
    expect(serviceOrders()[0]).toMatchObject({buyerAcceptance:acceptance,accepted:false,reversed:true});
    expect((await buyer("/download",{})).status).toBe(404);
    expect((await review(correction)).status).toBe(409);
  }finally{await stop(server);await stop(ownerServer);}
});
it("rejects expired and cross-order capabilities",async()=>{
  const {reference,token}=issueServiceOrder(request);
  confirmServicePayment(settle(reference)); fulfilServiceOrders();
  const server=createDeliveryServer("https://buyer.example.invalid");
  const base=await listen(server);
  const post=(t:string)=>fetch(base+"/order/status",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},body:JSON.stringify({token:t})});
  try{
    expect((await post("SV00000000000000"+token.slice(16))).status).toBe(404);
    const now=Date.now(); vi.spyOn(Date,"now").mockReturnValue(now+91*86400000);
    expect((await post(token)).status).toBe(404);
    const download=await fetch(base+"/download",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},body:JSON.stringify({token})});
    expect(download.status).toBe(404);
  }finally{await stop(server);}
});

it("keeps another Business order isolated from a valid buyer capability",async()=>{
  const first=issueServiceOrder(request);
  withSales(db=>{
    const now=Date.now(),quote=serviceQuote(request.serviceId,now+60000);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,serviceId) VALUES (3,'other','AU','inbound',?,60,1,?)").run(now-10000,request.serviceId);
    db.prepare("INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt) VALUES ('other','Other','https://other.example.invalid','evidence',?,'qualified','other@example.invalid',?)").run(now-9000,now-8000);
    db.exec("INSERT INTO demand_parallel_leads VALUES ('other',3)");
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind) VALUES ('other-sent','other','quote',?,'sent',?,?,'quote')").run(quote.body,now-7000,now-6000);
    db.prepare("INSERT INTO service_quotes(messageId,experimentId,serviceId,priceCents,expiresAt) VALUES ('other-sent',3,?,?,?)").run(request.serviceId,quote.priceCents,now+60000);
    db.prepare("INSERT INTO sales_replies VALUES ('other-reply','other','other@example.invalid','I accept csv-cleanup AUD $49.00',?)").run(now-5000);
  });
  const second=issueServiceOrder({...request,experimentId:3,leadId:"other",replyId:"other-reply",input:"city,total\nAdelaide,3"});
  confirmServicePayment(settle(first.reference)); fulfilServiceOrders();
  const server=createDeliveryServer("https://buyer.example.invalid");
  const base=await listen(server);
  const post=(token:string,reference:string)=>fetch(base+"/order/status",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},body:JSON.stringify({token,reference})});
  try{
    const status=await (await post(first.token,second.reference)).json();
    expect(status.payment).toBe("settled");
    expect((await (await post(second.token,first.reference)).json()).payment).toBe("unpaid");
    expect((await post(second.reference+first.token.slice(16),first.reference)).status).toBe(404);
  }finally{await stop(server);}
});
