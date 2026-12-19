import {expect,it} from "vitest";
import {createBusinessSalesFixture} from "./fixtures/business-sales-fixture.js";
import {recordSalesReply} from "../sales.js";
import {randomUUID} from "node:crypto";
import {commercialTick} from "../dashboard/commercial-operation.js";
import {salesTick} from "../dashboard/sales-service.js";
import {planCommand} from "../commerce/business-copies.js";
import {configureBusinessInbox} from "../commerce/business-sellers.js";
import {catalogueRevision,serviceMandate} from "../commerce/service-mandate.js";
import {readFinanceOverview} from "../manual-finance.js";

it("funds eligible commercial roles from actual accepted orders and paid product pilots",async()=>{
  const fixture=await createBusinessSalesFixture({commercial:true});
  const {origin,actualFetch,post,payment,growth}=fixture;
  const api=async(path:string,body:object)=>{
    const r=await actualFetch(origin+path,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)});
    const v=await r.json().catch(()=>null);
    expect(r.status,JSON.stringify(v)).toBeGreaterThanOrEqual(200);
    expect(r.status,JSON.stringify(v)).toBeLessThan(300);
    return v;
  };
  const sales=async(body:object)=>{
    const r=await post(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  const pay=async(body:object)=>{
    const r=await payment(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  const grow=async(body:object)=>{
    const r=await growth(body);const v=await r.json();
    expect(r.status,JSON.stringify(v)).toBe(200);return v;
  };
  try{
    await api("/api/openai",{key:"fixture"});
    await api("/api/agents",{id:"chief-of-staff",name:"Chief",instructions:"Review sales",provider:"openai"});
    await api("/api/payments",{action:"budget",seedCents:1000000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    await sales({action:"connect-business",key:fixture.key});
    await sales({action:"configure-business",market:"Australia",allowance:"5.00",enabled:true,approved:true});
    await sales({action:"provision-business-inbox",approved:true});
    await grow({action:"reconcile",evidence:"Fixture opening capital verified",cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    await sales({action:"restart-demand-test",hypothesis:"Australian supplier audits",market:"Australia",
      channel:"introductions",timeLimitMinutes:360,lossLimitAud:"10.00",usdRateCents:160,fxEvidence:"Fixture rate",approved:true});
    const invoices=[];
    for(let i=0;i<4;i++){
      const email="buyer"+i+"@example.invalid";
      const {lead}=await sales({action:"add-lead",organization:"Buyer "+i,sourceUrl:"https://buyer"+i+".example.invalid/",
        evidence:"Buyer requested an audit"});
      await sales({action:"qualify",id:lead.id,email,consent:"Buyer requested the fixed audit",approved:true});
      await sales({action:"record-demand-evidence",kind:"conversation",leadId:lead.id,
        evidence:"Buyer requested the fixed audit and has approved the scope",approved:true});
      const draft=await sales({action:"draft",id:lead.id});
      await sales({action:"send",id:draft.id,approved:true,qualifiedQuote:true});
      const replyId="accept-"+i;
      expect(recordSalesReply(lead.id,{id:replyId,from:email,text:"We accept the AUD 299 audit and scope.",receivedAt:Date.now()})).toBe(true);
      const invoice=await sales({action:"invoice",id:lead.id,replyId,approved:true,approvedFiles:true,
        before:"sku,unit_price\nABC,10.00",after:"sku,unit_price\nABC,12.50"});
      const state=await (await actualFetch(origin+"/api/sales")).json();
      const invoiceDraft=state.leads.find((l:{id:string})=>l.id===lead.id).messages.at(-1);
      await sales({action:"send",id:invoiceDraft.id,approved:true});
      await pay({action:"confirm",id:invoice.id,statementId:"bank-"+i,amount:"299.00",
        date:new Date().toISOString().slice(0,10),confirmed:true});
      invoices.push(invoice);
      if(i===3)break;
      const delivery=await sales({action:"draft-delivery",id:lead.id,orderId:invoice.id});
      await sales({action:"send",id:delivery.id,approved:true});
      await grow({action:"accept",id:invoice.id,customerId:"buyer-"+i,evidence:"Buyer accepted the delivered comparison",
        deliveryCostCents:0,legacyGstCents:0,taxEvidence:"Fixture seller is not GST registered",approved:true});
    }
    await grow({action:"reconcile",evidence:"Fixture bank and costs reconciled",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    const products=[];
    for(let i=0;i<2;i++){
      const pilot=await grow({action:"issue",id:"product-"+i,customerId:"product-buyer-"+i,buyerEmail:"product"+i+"@example.invalid",
        kind:"product",customerEvidence:"Buyer approved the original synthetic kit",ownerConfirmed:true,rightsConfirmed:true,
        refundableTermsAgreed:true,approved:true});
      await grow({action:"settle",id:pilot.id,statementId:"product-bank-"+i,amountAud:"39.00",
        date:new Date().toISOString().slice(0,10),approved:true});
      products.push(pilot);
    }
    const result=await grow({action:"reconcile",evidence:"Fixture bank and costs reconciled after preorders",
      cashExpensesCents:0,laborCents:0,holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    expect(result.methods.find((m:{method:number})=>m.method===5).blocker).toBeNull();
    expect(products[0].reference).toBeTruthy();
    const propose=async(method:number,reference:string,name:string)=>{
      const proposal={name,instructions:"Manage the approved scope.",business:{
        availableBudget:100,maxLoss:200,candidates:[{method,plan:1,evidence:"funded",evidenceRef:reference,
          assessedOn:new Date().toISOString().slice(0,10),expectedReceipts:1000,downsideReceipts:0,
          maxSpend:100,workerCap:100,daysToCash:14,costs:{workerOpenRouter:100,managementOpenRouter:0,
            acquisition:0,tools:0,fees:0,refunds:0,laborAndSupport:0,other:0}}]}};
      fixture.proposalOutput="\u0060\u0060\u0060worker-proposal\n"+JSON.stringify(proposal)+"\n\u0060\u0060\u0060";
      const run=await api("/api/agents/chief-of-staff/run",{requestId:randomUUID(),prompt:"Review the funded business and propose one Worker."});
      expect(run.state).toBe("succeeded");
      await grow({action:"reconcile",evidence:"Fixture model charges reconciled",cashExpensesCents:0,laborCents:0,
        holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
      const response=await actualFetch(origin+"/api/playbook-proposals/"+run.id);
      const review=await response.json();
      expect(response.status,JSON.stringify(review)).toBe(200);
      expect(review.kind).toBe("business");
      expect(review.recommended,JSON.stringify(review)).toEqual({method,plan:1});
      await api("/api/agents",{id:name,name:proposal.name,instructions:proposal.instructions,provider:"openai",
        proposalApproval:{jobId:run.id,fingerprint:review.fingerprint,method,plan:1,lessonIds:[]}});
    };
    const growthState=await (await growth()).json();
    const order=growthState.orders.find((o:{id:string})=>o.id===invoices[3].id);
    await propose(9,order.invoiceId,"audit-manager");
    await propose(5,products[0].reference,"product-manager");
    const status=await (await actualFetch(origin+"/api/commercial-operation")).json();
    expect(status.blockers).toEqual([]);
    expect(status.channels,JSON.stringify(status.channels)).toEqual([]);
    expect(status.running).toBe(false);
    await api("/api/commercial-operation",{action:"start",revision:status.revision,confirmation:status.confirmation,confirmed:true});
    const sentBeforeTick=fixture.sends;
    await commercialTick();
    expect(fixture.sends).toBe(sentBeforeTick);
    const running=await (await actualFetch(origin+"/api/commercial-operation")).json();
    expect(running.running).toBe(true);
    expect(running.teams.map((t:{managerId:string})=>t.managerId).sort()).toEqual(["audit-manager","product-manager"]);
    expect(fixture.providerCalls).toBeGreaterThanOrEqual(2);
    const services=await api("/api/commercial-operation/services",{action:"select",ids:["csv-cleanup"],
      version:serviceMandate().version,catalogue:catalogueRevision,confirmed:true});
    expect(services.ids).toContain("csv-cleanup");
    const finderState=await (await actualFetch(origin+"/api/commercial-operation/finders")).json();
    const finders=finderState.items;
    expect(finders).toHaveLength(2);
    const permissions:{businessId:string;buyerId:string;offerId:string;recipient:string;evidence:string;expiresAt:number;confirmed:boolean}[]=[];
    for(const [i,f] of finders.entries()){
      const copy=JSON.parse(planCommand({action:"save",template:"csv-cleanup",brand:i?"South Data":"North Data"},()=>{}));
      configureBusinessInbox(copy.id,fixture.email,true);
      const expiresAt=Date.now()+86400000;
      const recipient="scoped"+i+"@example.invalid";
      await sales({action:"communication-mandate",revision:0,approved:true,scope:{
        businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",recipients:[recipient],
        channel:"email",classes:["introduction","reply"],maxPerRecipient:10,windowHours:24,maxPerWindow:100,expiresAt}});
      await sales({action:"communication-channel",businessId:f.businessId,seller:fixture.email,offerId:"csv-cleanup",
        revision:1,lawfulBasis:"Owner reviewed requested Australian email",platformBasis:"Provider allows requested email",expiresAt,approved:true});
      await api("/api/commercial-operation",{action:"introduction-seller",businessId:f.businessId,copyId:copy.id,revision:0,confirmed:true});
      await api("/api/commercial-operation",{action:"finder-public-request",businessId:f.businessId,serviceId:"csv-cleanup",
        url:"https://scoped"+i+".example.invalid/request",organizationUrl:"https://scoped"+i+".example.invalid",
        window:"current",observedAt:Date.now()-1000,deadline:new Date(expiresAt).toISOString(),
        text:"Looking for help to clean our CSV file.",permission:"Owner verified public request permits research",
        status:"open",confirmed:true});
    }
    await commercialTick();
    for(const [i,f] of finders.entries()){
      const r=await (await actualFetch(origin+"/api/commercial-operation/finders?businessId="+f.businessId)).json();
      const buyer=r.introductions.buyers.find((b:{state:string})=>b.state==="qualified");
      expect(buyer,JSON.stringify(r.introductions)).toBeTruthy();
      const permission={businessId:f.businessId,buyerId:buyer.buyerId,offerId:"csv-cleanup",
        recipient:"scoped"+i+"@example.invalid",evidence:"Buyer requested this quote at this address",
        expiresAt:Date.now()+3600000,confirmed:true};
      permissions.push(permission);
      await api("/api/commercial-operation",{action:"introduction-permission",...permission});
    }
    await api("/api/commercial-operation",{action:"stop",revision:running.revision,confirmed:true});
    const beforeStop=fixture.sends;
    await salesTick();
    expect(fixture.sends).toBe(beforeStop);
    await grow({action:"reconcile",evidence:"Fixture model and inbox usage reconciled",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    const stopped=await (await actualFetch(origin+"/api/commercial-operation")).json();
    await api("/api/commercial-operation",{action:"start",revision:stopped.revision,confirmation:stopped.confirmation,confirmed:true});
    const budget=readFinanceOverview(null).budget;
    expect(budget.availableCents,JSON.stringify(budget)).toBeGreaterThan(0);
    await salesTick();
    expect(fixture.sends).toBe(beforeStop+1);
    // Each provider send changes the cost evidence. Reconcile it before the
    // next Business can spend under the standing authority.
    await grow({action:"reconcile",evidence:"Fixture first introduction charge reconciled",cashExpensesCents:0,laborCents:0,
      holdsCents:0,otherCommitmentsCents:0,usdRateCents:160,approved:true});
    await salesTick();
    await salesTick();
    const afterSend=await Promise.all(finders.map((f:{businessId:string})=>actualFetch(origin+"/api/commercial-operation/finders?businessId="+f.businessId).then(r=>r.json())));
    expect(fixture.sends,JSON.stringify(afterSend.map(v=>v.introductions.effects))).toBe(beforeStop+permissions.length);
  }finally{await fixture.close();}
},120000);
