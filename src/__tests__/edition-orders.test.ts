import {commercialTick} from "../dashboard/commercial-operation.js";
import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {productServices} from "../commerce/products/index.js";
import {editionsFor} from "../commerce/product-editions.js";
import {fulfilService} from "../commerce/service-catalog.js";
import {decideOperation} from "../commerce/commercial-mandate.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {recordProposalCapacity} from "../commerce/service-proposals.js";
import {allServices} from "../commerce/service-catalog.js";
import {editionReview,publishEditions,setEditionPublishing} from "../commerce/edition-publication.js";
import {serviceSignals} from "../commerce/service-discovery.js";
import {growthService} from "../commerce/growth-service.js";
import {downloadServiceOrder,confirmServicePayment,issueServiceOrder,fulfilServiceOrders} from "../commerce/service-orders.js";
import * as sales from "../sales.js";

it.each([0,1,2])("locks all 50 fixed editions at index %i to their own quotes, seller permissions, buyers and cleared payments",async index=>{
  const home=mkdtempSync(join(tmpdir(),"edition-order-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  try{
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
      f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });

    const ids=productServices.map(s=>s.id);
    selectServices(ids,0,catalogueRevision,true);
    for(const service of allServices.filter(s=>ids.includes(s.id)))
      recordProposalCapacity({serviceId:service.id,minutes:service.minutes,hourlyCents:1,otherCents:0,
        availableMinutes:1000000,turnaroundHours:48,validUntil:Date.now()+86400000,evidence:"Measured fixture",approved:true});
    withSales(db=>demandStore(db).start({serviceOnly:true,hypothesis:"Validate approved digital services using inbound requests",market:"Australia",
      channel:"inbound",timeLimitMinutes:360,businessCeilingMills:0,offerVersion:"standard",lossLimitCents:0,usdRateCents:null,fxEvidence:null}));
    decideOperation(true,0,true);
    const {binding}=editionReview();
    setEditionPublishing(binding);
    expect(publishEditions(serviceSignals(ids))).toBe(50);
    growthService({action:"reconcile",approved:true,evidence:"Fixture reconciliation",cashExpensesCents:0,
      laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    const signals=serviceSignals(ids).map(e=>({...e,completed:2,offers:2,netCents:1400}));
    for(let step=1;step<=index;step++)expect(publishEditions(signals,Date.now()+step*86400000)).toBe(50);
    const account="seller@example.invalid";
    for(const s of productServices){
      const email=s.id+"@example.invalid";
      sales.recordBusinessInbound(account,{id:"website-"+s.id,threadId:"web-"+s.id,from:email,subject:s.name+" [edition:"+s.id+":"+index+"]",
        text:"Please send me a quote for "+s.keywords[0]+". You may reply about this enquiry only.",receivedAt:Date.now()});
    }
    for(const lead of sales.salesLeads()){
      sales.qualifySalesLead(lead.id,lead.enquiry!.from,"Explicit buyer permission");
    }
    await commercialTick();
    sales.prepareParallelDrafts(20);
    sales.prepareParallelDrafts(20);
    const all=sales.salesLeads();
    const orders=[];
    for(const service of productServices){
      const from=service.id+"@example.invalid";
      const lead=all.find(l=>l.email===from)!;
      let draft=lead.messages[0];
      const product=editionsFor(service.id)[index];
      expect(draft.body).toContain(product.title);
      if(!orders.length){
        const original=draft;
        withSales(db=>{
          db.prepare("UPDATE sales_messages SET quoteExpiresAt=1 WHERE id=?").run(original.id);
          db.prepare("UPDATE service_quotes SET expiresAt=1 WHERE messageId=?").run(original.id);
        });
        expect(sales.salesDraftReviews([sales.salesLead(lead.id)])[0].review?.staleTerms).toBe(true);
        expect(()=>sales.claimSalesMail(original.id,account,true,true)).toThrow(/replace/i);
        draft=sales.replaceSalesDraft(lead.id,original.id).review.draft;
        expect(draft.id).not.toBe(original.id);
        expect(draft.body).toContain(product.title);
        expect(()=>sales.claimSalesMail(draft.id,account,false,true)).toThrow(/approve/i);
      }
      const line=draft.body.split("\n").find(s=>s.startsWith("I accept "))!;
      expect(line).toContain("proposal ");
      if(!orders.length){
        setEditionPublishing(null);
        expect(()=>sales.claimSalesMail(draft.id,account,true,true)).toThrow();
        setEditionPublishing(binding);
      }
      sales.claimSalesMail(draft.id,account,true,true);
      sales.finishSalesMail(draft.id,{id:"sent-"+service.id,threadId:"web-"+service.id});
      const experimentId=withSales(db=>db.prepare("SELECT experimentId FROM service_quotes WHERE messageId=?").pluck().get(draft.id)) as number;
      const replyId="accept-"+service.id;
      const request={leadId:lead.id,serviceId:service.id,experimentId,replyId,input:"",approved:true,inputApproved:true};
      if(!orders.length){
        sales.recordSalesReply(lead.id,{id:"wrong",from,text:line+" altered",receivedAt:Date.now()});
        expect(()=>issueServiceOrder({...request,replyId:"wrong"})).toThrow();
      }
      sales.recordSalesReply(lead.id,{id:replyId,from,text:line,receivedAt:Date.now()});
      expect(()=>issueServiceOrder({...request,input:editionsFor(service.id)[(index+1)%3].input})).toThrow();
      const order=issueServiceOrder(request);
      expect(issueServiceOrder(request)).toEqual(order);
      expect(order.invoice).toContain(product.title);
      expect(()=>downloadServiceOrder(order.token)).toThrow();
      confirmServicePayment({reference:order.reference,statementId:"bank-"+service.id,approved:true,amountAud:(service.priceCents/100).toFixed(2),
        date:new Intl.DateTimeFormat("sv-SE",{timeZone:"Australia/Sydney"}).format(Date.now())});
      orders.push({token:order.token,id:service.id,input:product.input});
    }
    expect([fulfilServiceOrders(),fulfilServiceOrders(),fulfilServiceOrders(),fulfilServiceOrders()]).toEqual([20,20,10,0]);
    for(const order of orders)expect(downloadServiceOrder(order.token).file).toEqual(fulfilService(order.id,order.input));
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
},60000);
