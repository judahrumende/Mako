import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import {fulfilService,verifyService} from "./service-catalog.js";
import type {Proposal} from "./service-proposals.js";

export type MilestoneInput={label:string;amountCents:number;input:string};
export type Milestone=MilestoneInput & {checksum:string;filename:string};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function milestoneOutput(serviceId:string,input:string){
  const file=fulfilService(serviceId,input);
  if(!verifyService(serviceId,input,file))throw Error("Milestone output requires review.");
  return file;
}
export function agreedMilestones(serviceId:string,total:number,values:unknown):Milestone[]{
  if(!Array.isArray(values)||values.length<2||values.length>8)throw Error("Provide two to eight agreed stages.");
  const result=values.map((v:MilestoneInput)=>{
    if(!v || typeof v.label!=="string" || !v.label.trim() || v.label.length>100 ||
      /[\r\n]/.test(v.label) || !Number.isSafeInteger(v.amountCents)||v.amountCents<=0 ||
      typeof v.input!=="string" || Buffer.byteLength(v.input)>65536)throw Error("Check each agreed stage.");
    const file=milestoneOutput(serviceId,v.input);
    return {label:v.label.trim(),amountCents:v.amountCents,input:v.input,
      checksum:hash(JSON.stringify([serviceId,v.input,file])),filename:file.filename};
  });
  if(result.reduce((n,s)=>n+s.amountCents,0)!==total)throw Error("Stage amounts must equal the quoted total.");
  return result;
}
export function checkedMilestone(serviceId:string,stage:Milestone){
  const file=milestoneOutput(serviceId,stage.input);
  if(hash(JSON.stringify([serviceId,stage.input,file]))!==stage.checksum || file.filename!==stage.filename)
    throw Error("Milestone output changed. Review before proceeding.");
  return file;
}
export function milestoneReference(order:string,index:number){
  return "SV"+hash(JSON.stringify(["milestone",order,index])).slice(0,14).toUpperCase();
}
export function milestoneSchema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS service_milestones(
    reference TEXT PRIMARY KEY,orderRef TEXT NOT NULL REFERENCES service_orders(reference),
    ordinal INTEGER NOT NULL,terms TEXT NOT NULL,transmittedAt INTEGER,correction TEXT,correctedAt INTEGER,
    UNIQUE(orderRef,ordinal))`);
}
export type MilestoneRow={reference:string;orderRef:string;ordinal:number;terms:string;
  transmittedAt:number|null;correction:string|null;correctedAt:number|null};
export function milestoneRows(db:Database.Database,order:string){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_milestones'").get())return [];
  return db.prepare<[string],MilestoneRow>("SELECT * FROM service_milestones WHERE orderRef=? ORDER BY ordinal").all(order);
}
export function createMilestones(db:Database.Database,order:string,p:Proposal){
  if(!p.milestones)return;
  const stages=agreedMilestones(p.serviceId,p.priceCents,p.milestones);
  if(JSON.stringify(stages)!==JSON.stringify(p.milestones))throw Error("Accepted milestone terms changed.");
  milestoneSchema(db);
  for(const [i,s] of stages.entries()){
    const reference=milestoneReference(order,i);
    if(db.prepare("SELECT 1 FROM service_orders WHERE reference=?").get(reference))throw Error("Milestone reference conflict.");
    db.prepare("INSERT INTO service_milestones(reference,orderRef,ordinal,terms) VALUES(?,?,?,?)")
      .run(reference,order,i,JSON.stringify(s));
  }
}
// The provider binds each distinct stage to the original accepted proposal.
export function milestoneBinding(db:Database.Database,reference:string){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_milestones'").get())return;
  const row=db.prepare<[string],MilestoneRow & {proposal:string;acceptedAt:number;fingerprint:string;priceCents:number;serviceId:string;experimentId:number;leadId:string}>(`
    SELECT m.*,p.terms AS proposal,p.acceptedAt,o.fingerprint,o.priceCents,o.serviceId,o.experimentId,o.leadId
    FROM service_milestones m JOIN accepted_proposals p ON p.reference=m.orderRef
    JOIN service_orders o ON o.reference=m.orderRef WHERE m.reference=?`).get(reference);
  if(!row)return;
  const p=JSON.parse(row.proposal) as Proposal, s=JSON.parse(row.terms) as Milestone;
  if(!p.milestones || milestoneReference(row.orderRef,row.ordinal)!==reference ||
    JSON.stringify(p.milestones[row.ordinal])!==row.terms || p.priceCents!==row.priceCents ||
    p.serviceId!==row.serviceId || p.leadId!==row.leadId || p.experimentId!==row.experimentId ||
    p.milestones.reduce((n,x)=>n+x.amountCents,0)!==p.priceCents)throw Error("Accepted milestone terms changed.");
  checkedMilestone(p.serviceId,s);
  return {row,p,s};
}
