import {readSales} from "../sales-store.js";
import {exceptionRecord,exceptionContext,checkExceptionRevision,type RequestedTerms} from "./deal-exception-records.js";
import {applyDealDecision} from "./service-proposals.js";
import {allServices} from "./service-catalog.js";

export function exceptionInbox(){
  return readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='deal_exceptions'").get())return [];
    const ids=db.prepare<[],{id:number}>("SELECT id FROM deal_exceptions WHERE state='pending' ORDER BY deadline,id").all();
    return ids.map(({id})=>{
      const r=exceptionRecord(db,id)!;
      const ctx=exceptionContext(db,r.messageId,r.request.currency);
      let current=true;
      try{checkExceptionRevision(db,r);}catch{current=false;}
      const service=allServices.find(s=>s.id===ctx.row.serviceId);
      return {id:r.id,revision:r.revision,messageId:r.messageId,state:r.state,requested:r.request,
        business:ctx.business?.brand??"",buyer:ctx.row.organization,recipient:ctx.row.email,service:service?.name??ctx.row.serviceId,
        sample:"/api/commercial-operation/example/"+ctx.row.serviceId,deadline:r.deadline,current,
        evidence:{source:ctx.row.sourceUrl,detail:ctx.row.evidence,reason:r.reason},
        callBrief:"Discuss "+(service?.name??ctx.row.serviceId)+" with "+ctx.row.organization+
          ". Confirm the requested price and timing against the listed scope. Do not promise additional work.",
        consequence:"Approval updates this one draft. Sending still requires current permission and the normal message checks. Declining leaves the draft unchanged.",
        recommendation:r.request.claims!==undefined || r.request.commitments!==undefined
          ?"Revise to the supported scope without unsupported claims."
          :"Review the requested price and delivery time against current costs and capacity."};
    });
  })??[];
}
export function decideDealException(input:{id:number;revision:string;decision:"approve"|"decline"|"revise";
  confirmed:boolean;terms?:RequestedTerms}){
  return applyDealDecision(input);
}
