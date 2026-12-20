import {createHash} from "node:crypto";
import {readSales} from "../sales-store.js";
import {operationStore} from "./commercial-mandate.js";
import {baselineRoster} from "./baseline-roster.js";
import {managerQualifications} from "./customer-finder.js";
import {routedBusinessInquiries} from "./scoped-inbound.js";
import {serviceOrders,verifiedOutput,type RecordRow} from "./service-orders.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {sellerFor} from "./introduction-seller.js";
import {recordBusinessCase,type BusinessCaseInput} from "./universal-dispatch.js";

const hash=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const table=(db:import("better-sqlite3").Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
export function invalidateUniversalIntake(){
  operationStore(true,db=>{
    if(table(db,"universal_intake"))db.prepare("UPDATE universal_intake SET active=0").run();
  });
}

// Project existing records into review cases. The originating services retain
// all contact, payment and delivery authority.
export function reconcileUniversalIntake(now:number){
  const teams=[...new Map(baselineRoster().map(r=>[r.businessId,r.managerId])).entries()];
  const ventures=operationStore(false,db=>table(db,"ventures")?
    db.prepare<[],{id:string;key:string;managerId:string}>("SELECT id,key,managerId FROM ventures WHERE state!='retired'").all():[]);
  const copies=readSales(db=>table(db,"business_copies")?
    db.prepare<[],{id:string;experimentId:number|null}>("SELECT id,experimentId FROM business_copies").all():[])??[];
  const links=new Map<string,{businessId:string;managerId:string;experimentId:number|null;copyId?:string}>();
  for(const [businessId,managerId] of teams){
    const v=ventures.find(v=>v.id===businessId && v.managerId===managerId);
    if(!v)continue;
    const seller=sellerFor(businessId);
    const demand=/^demand:(\d+)$/.exec(v.key);
    const copy=copies.find(c=>c.id===seller?.copyId || !!demand && c.experimentId===Number(demand[1]));
    links.set(businessId,{businessId,managerId,experimentId:copy?.experimentId??null,copyId:copy?.id});
  }
  const inputs:BusinessCaseInput[]=[];
  function add(link:{businessId:string;managerId:string},kind:BusinessCaseInput["kind"],subject:string,
    source:string,observedAt:number,evidence:string,support?:BusinessCaseInput["support"]){
    if(!Number.isSafeInteger(observedAt) || observedAt<=0 || observedAt>now)return;
    const text=evidence.slice(0,1000);
    inputs.push({...link,kind,subject:subject.slice(0,1000),source:source.slice(0,1000),
      observedAt,revision:hash([source,observedAt,text,support]),evidence:text,support});
  }
  for(const link of links.values()){
    for(let offset=0;;offset+=100){
      const page=managerQualifications(link.businessId,link.managerId,offset,now);
      for(const q of page){
        const p=q.evidence;
        if(q.qualification.state==="qualified")
          add(link,"enquiry",q.buyerId,p.source,p.observedAt,JSON.stringify({fit:p.fit,need:p.need,
            permission:"Research handoff grants no contact permission.",qualification:q.qualification.state}));
        if(p.sourceKind==="request" && p.deadline && p.deadline>now && ["qualified","watch"].includes(q.qualification.state))
          add(link,"discovery",q.buyerId,p.source,p.observedAt,JSON.stringify({need:p.need,deadline:p.deadline}));
      }
      if(page.length<100)break;
    }
  }
  const inquiries=routedBusinessInquiries(now);
  const orders=serviceOrders();
  const ledger=readCustomerPaymentLedger(now);
  for(const i of inquiries){
    const link=[...links.values()].find(l=>l.copyId===i.businessId || l.businessId===i.businessId);
    if(!link)continue;
    if(/\b(damag(?:e|ed)|broken|lost|missing delivery|not delivered|complaint|refund|disput(?:e|ed))\b/i.test(i.text)){
      const disputed=/\b(disput(?:e|ed)|refund|charged|charge|amount)\b/i.test(i.text);
      const damaged=/\b(damag(?:e|ed)|broken|lost|missing|not delivered)\b/i.test(i.text);
      const reference=/\bSV[0-9A-F]{14}\b/.exec(i.text)?.[0];
      const order=orders.find(o=>o.reference===reference && o.experimentId===link.experimentId);
      const payment=ledger.payments.find(p=>p.reference===reference && p.cohort===String(link.experimentId));
      const support=disputed&&damaged ? {
        "delivery-coordinator":{source:order?"order:"+order.reference:"inbox:"+i.id,
          evidence:order?JSON.stringify({reference:order.reference,production:order.productionState,
            delivery:order.deliveryState,acceptance:order.deliveryAcceptanceState}):"No matched order proof is available."},
        "money-monitor":{source:payment?"payment:"+payment.paymentId:"inbox:"+i.id,
          evidence:payment?JSON.stringify({reference:payment.reference,state:payment.state,currency:payment.currency,
            amountCents:payment.amountCents,netCents:payment.netCents}):"No matched settlement evidence is available."}
      } : undefined;
      add(link,disputed&&damaged?"damaged-dispute":"complaint","inbox:"+i.id,"inbox:"+i.id,i.receivedAt,i.text,support);
    }
  }
  const accepted=readSales(db=>table(db,"accepted_proposals")?
    new Set(db.prepare<[],{reference:string}>("SELECT reference FROM accepted_proposals").all().map(r=>r.reference)):new Set<string>())??new Set<string>();
  for(const order of orders){
    const link=[...links.values()].find(l=>l.experimentId!==null && l.experimentId===order.experimentId);
    if(!link || !accepted.has(order.reference))continue;
    const output=readSales(db=>{
      const row=db.prepare<[string],RecordRow>("SELECT * FROM service_orders WHERE reference=?").get(order.reference);
      if(!row)return false;
      try{verifiedOutput(db,row);return true;}catch{return false;}
    })??false;
    const facts={reference:order.reference,outputVerified:output,settlement:order.paymentState,
      delivery:order.deliveryState,acceptance:order.deliveryAcceptanceState};
    const at=Math.max(order.issuedAt,order.buyerAcceptance?.at??0,order.transmittedAt??0);
    add(link,"order",order.reference,"order:"+order.reference,at,JSON.stringify(facts));
  }
  for(const p of ledger.payments){
    const link=[...links.values()].find(l=>l.experimentId!==null && String(l.experimentId)===p.cohort);
    if(link && p.state!=="test" && (p.state!=="settled" || !orders.some(o=>o.reference===p.reference)))
      add(link,"receipt",p.reference,"payment:"+p.paymentId,p.observedAt,JSON.stringify({
        reference:p.reference,state:p.state,currency:p.currency,netCents:p.netCents}));
  }
  // Repeated contradictions require distinct, current sourced observations.
  for(const link of links.values()){
    if(link.experimentId===null)continue;
    const rows=operationStore(false,db=>table(db,"offer_review_evidence")?
      db.prepare<[number],{observationId:string;evidence:string}>(`SELECT observationId,evidence FROM offer_review_evidence e
        WHERE experimentId=? AND id=(SELECT MAX(n.id) FROM offer_review_evidence n
          WHERE n.experimentId=e.experimentId AND n.observationId=e.observationId)`).all(link.experimentId!):[]);
    const contradictions=rows.map(r=>({id:r.observationId,...JSON.parse(r.evidence) as {
      observedAt:number;buyerProblem:string;payment:{source:string}}}))
      .filter(r=>r.observedAt<=now && now-r.observedAt<30*86400000 &&
        /\b(contradict(?:ion|s|ed)?|inconsistent|advertised|misleading)\b/i.test(r.buyerProblem));
    if(new Set(contradictions.map(r=>r.payment.source)).size>=2){
      const at=Math.max(...contradictions.map(r=>r.observedAt));
      add(link,"offer-contradiction","offer:"+link.experimentId,"offer-review:"+link.experimentId,at,
        JSON.stringify(contradictions.map(r=>({id:r.id,problem:r.buyerProblem}))));
    }
  }
  const ids=inputs.map(i=>({id:recordBusinessCase(i),revision:i.revision}));
  operationStore(true,db=>{
    db.exec("CREATE TABLE IF NOT EXISTS universal_intake(caseId TEXT PRIMARY KEY,active INTEGER NOT NULL)");
    db.transaction(()=>{
      db.prepare("UPDATE universal_intake SET active=0").run();
      if(!ids.length)return;
      const put=db.prepare("INSERT INTO universal_intake VALUES(?,1) ON CONFLICT(caseId) DO UPDATE SET active=1");
      const current=db.prepare("SELECT 1 FROM universal_cases WHERE id=? AND revision=?");
      for(const {id,revision} of ids)if(current.get(id,revision))put.run(id);
    }).immediate();
  });
  return ids.length;
}
