import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { withFinance } from "../manual-finance.js";
import { verifyFixtureTradingIdentity } from "./fixtures/trading-evidence.js";
import { products, productServices } from "../commerce/products/index.js";
import { productTool } from "../commerce/chief-product-tools.js";
import { acceptProductQuote,approveProductCopy,approveProductQuote,buyerProductView,confirmProductPayment,
  downloadProduct,draftProductQuote,fulfilDueProducts,issueProductInvoice,productWorkspace,quoteDigest,
  recordProductOutcome,reverseProductPayment,submitProductEnquiry } from "../commerce/product-workflow.js";

let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"product-workflow-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL","");
  const m=operatingMandate();
  confirmOperatingMandate({policyVersion:m.policyVersion,expectedRevision:0,confirm:true,terms:{
    research:true,supplierAudits:false,manageTeams:false,customerReplies:true,openAi:true,
    tavily:false,agentMail:false,inboundOnly:true,monthlyAudCents:1000,monthlyUsdCents:0,
    reserveAudCents:0,growthPercent:0
  }});
  const identity={name:"Fixture",abn:"51824753556",contact:"owner@example.net",gst:"not-registered"};
  withFinance(f=>{f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});f.saveBusinessIdentity({...identity,approved:true});});
  verifyFixtureTradingIdentity(identity);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});

it("runs every scoped offer through Chief, buyer approval, exact settlement, delivery and reversal",()=>{
  expect(productServices).toHaveLength(50);
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now());
  const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  let firstToken="",firstRef="";
  for(const service of productServices){
    const p=products.get(service.id)!;
    const saved=JSON.parse(productTool({action:"save",template:service.id,brand:"Brand "+service.id},()=>{}));
    approveProductCopy(saved.id,true);
    const {token}=submitProductEnquiry({copyId:saved.id,buyer:"Fixture buyer",email:service.id+"@example.net",input:p.example,permission:true});
    const review=JSON.parse(productTool({action:"discover"},()=>{}));
    const enquiry=review.find((r:{copyId:string})=>r.copyId===saved.id);
    expect(enquiry).toBeTruthy();
    expect(()=>draftProductQuote(enquiry.id,"")).toThrow();
    const quote=draftProductQuote(enquiry.id,due);
    expect(quote.dueDate).toBe(due);
    expect(()=>acceptProductQuote(token,quoteDigest(enquiry.id).hash,true)).toThrow();
    const q=quoteDigest(enquiry.id);
    approveProductQuote(enquiry.id,q.hash!,true);
    acceptProductQuote(token,q.hash,true);
    const {reference}=issueProductInvoice(enquiry.id,true);
    expect(issueProductInvoice(enquiry.id,true).reference).toBe(reference);
    expect(()=>downloadProduct(token)).toThrow();
    expect(()=>confirmProductPayment(reference,"bad-"+service.id,"0.01",date,true)).toThrow();
    confirmProductPayment(reference,"deposit-"+service.id,(service.priceCents/100).toFixed(2),date,true);
    fulfilDueProducts();
    expect(downloadProduct(token)).toEqual(p.build(p.example));
    recordProductOutcome(reference,0,"Fixture costs","Separate buyer acceptance "+service.id,true);
    if(!firstToken){firstToken=token;firstRef=reference;}
  }
  expect(productWorkspace().enquiries.filter(e=>e.acceptance)).toHaveLength(50);
  reverseProductPayment(firstRef,"Fixture refund",true);
  expect(()=>downloadProduct(firstToken)).toThrow();
  expect(()=>downloadProduct("invalid")).toThrow();
},120000);

it("keeps branded copies independent and rejects reused names and changed quotes",()=>{
  const a=JSON.parse(productTool({action:"save",template:"colouring",brand:"Blue Reef"},()=>{}));
  const b=JSON.parse(productTool({action:"save",template:"colouring",brand:"Green Reef"},()=>{}));
  expect(a.id).not.toBe(b.id);
  expect(()=>productTool({action:"save",template:"salon-posts",brand:"Blue Reef"},()=>{})).toThrow();
  approveProductCopy(a.id,true);
  const p=products.get("colouring")!;
  expect(()=>submitProductEnquiry({copyId:b.id,buyer:"Buyer",email:"b@example.net",input:p.example,permission:true})).toThrow();
  expect(()=>submitProductEnquiry({copyId:a.id,buyer:"Buyer",email:"b@example.net",input:p.example,permission:false})).toThrow();
});

it("serves the isolated buyer pages and rejects cross-origin or owner API access",async()=>{
  const {createServer}=await import("node:http");
  const {productRoutes}=await import("../dashboard/product-routes.js");
  async function listen(server:import("node:http").Server){
    await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
    const a=server.address();if(!a||typeof a==="string")throw Error("No listener.");return a.port;
  }
  async function close(server:import("node:http").Server){
    server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  }
  const probe=createServer(), port=await listen(probe);await close(probe);
  vi.stubEnv("ARCHIPELAGO_PRODUCT_PORT",String(port));
  vi.stubEnv("ARCHIPELAGO_PRODUCT_ORIGIN","https://products.example.invalid");
  const routes=productRoutes();
  const server=createServer((request,response)=>{
    const url=new URL(request.url??"/","http://127.0.0.1");
    void routes.owner({request,response,pathname:url.pathname,searchParams:url.searchParams}).then(v=>{
      if(v===false){response.writeHead(404);response.end();}
    });
  });
  try{
    const owner="http://127.0.0.1:"+await listen(server), buyer="http://127.0.0.1:"+port;
    const post=(url:string,origin:string,body:object)=>fetch(url,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
    expect((await post(owner+"/api/product-workflows",owner,{action:"start",confirmed:true})).status).toBe(200);
    const copy=saveForHttp();
    approveProductCopy(copy.id,true);
    const page=await fetch(buyer+"/services/"+copy.id);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Request quote");
    expect((await fetch(buyer+"/api/product-workflows")).status).toBe(404);
    const data={copyId:copy.id,buyer:"Buyer",email:"buyer@example.net",input:products.get("colouring")!.example,permission:true};
    expect((await post(buyer+"/api/enquiry","https://wrong.example.invalid",data)).status).toBe(404);
    const response=await post(buyer+"/api/enquiry","https://products.example.invalid",data);
    expect(response.status).toBe(200);
    const {token}=await response.json();
    const view=await post(buyer+"/api/view","https://products.example.invalid",{token});
    expect(await view.json()).toMatchObject({quote:null,accepted:false});
  }finally{routes.close();await close(server);}
  function saveForHttp(){return JSON.parse(productTool({action:"save",template:"colouring",brand:"HTTP Reef"},()=>{}));}
});
