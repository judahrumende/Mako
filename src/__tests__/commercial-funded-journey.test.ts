import {expect,it} from "vitest";
import {createBusinessSalesFixture} from "./fixtures/business-sales-fixture.js";
import {recordSalesReply} from "../sales.js";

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
        deliveryCostCents:0,approved:true});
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
  }finally{await fixture.close();}
},120000);
