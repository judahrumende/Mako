import {draftRows,saveEditionDraft,verifyDraft} from "./edition-drafts.js";
// A release is a public offer for an exact deliverable. The buyer listener
// never serves the output itself. Paid orders retain their own frozen inputs.
import {createHash} from "node:crypto";
import {privateRead, privateWrite} from "../inference/chatgpt-session.js";
import {readFinanceDatabase} from "../manual-finance.js";
import {commercialEnabled, commercialMandate, operationStore} from "./commercial-mandate.js";
import {serviceMandate} from "./service-mandate.js";
import {productServices} from "./products/index.js";
import {editionsFor} from "./product-editions.js";
import {fulfilService,verifyService} from "./service-catalog.js";
import type {ServiceEvidence} from "./service-discovery.js";
import {commercialAccountingVerified} from "./commercial-evidence.js";
import {growthSnapshot} from "./growth-snapshot.js";

const grant="direct-editions.json";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const day=86400000;
type Release={serviceId:string;idx:number;checksum:string;releasedAt:number;basis:string};
export type PublishedEdition=Release & {title:string;summary:string;path:string;format:string};
const pathFor=(id:string,i:number)=>"/services/"+id+"/editions/"+(i+1);

// Process-local cache only for immutable source catalogue data, never approvals,
// buyer records, seller identity or sales evidence.
const library=new Map<string,ReturnType<typeof compile>>();
function compile(id:string){
  const entries=editionsFor(id);
  if(!entries.length)throw Error("Missing editions for "+id);
  const seen=new Set<string>();
  return entries.map(({title,summary,input},idx)=>{
    if(!title.trim()||!summary.trim()||title.length>140||summary.length>800)throw Error("Invalid product copy for "+id);
    const file=fulfilService(id,input);
    const checksum=hash(file.content);
    if(!verifyService(id,input,file)||seen.has(checksum))throw Error("Unverified or repeated edition for "+id);
    seen.add(checksum);
    return {serviceId:id,idx,title,summary,format:file.filename.split(".").at(-1)!,path:pathFor(id,idx),
      checksum:hash(JSON.stringify([id,title,summary,input,file.filename,file.mime,checksum]))};
  });
}
function catalogue(id:string){
  if(!library.has(id))library.set(id,compile(id));
  return [...library.get(id)!];
}
export function editionReview(){
  const selection=serviceMandate();
  const services=productServices.filter(s=>selection.ids.includes(s.id));
  const products=services.map(s=>({id:s.id,priceCents:s.priceCents,editions:catalogue(s.id)}));
  if(!products.length||!commercialEnabled())throw Error("Enable commercial operations and select download offers.");
  const seller=readFinanceDatabase(db=>db.prepare("SELECT name,abn,contact,gst FROM business_identity").get());
  if(!seller)throw Error("Confirm seller identity in Finance.");
  const binding=hash(JSON.stringify([commercialMandate()?.revision,selection.version,seller,products]));
  return {binding,products};
}
export function setEditionPublishing(binding:string|null){
  if(binding===null){privateWrite(grant,"paused");return;}
  if(editionReview().binding!==binding)throw Error("Review the current edition catalogue.");
  privateWrite(grant,binding);
}
// Every publication entry point resolves the same current seller approval.
function approvedReview(){
  const token=privateRead(grant);
  if(!token||token==="paused")return;
  try{
    const review=editionReview();
    if(token===review.binding)return review;
  }catch{ /* Changed or unavailable prerequisites invalidate the grant. */ }
}
export function isEditionGrantCurrent(binding:string){
  return approvedReview()?.binding===binding;
}
function current(){
  const review=approvedReview();
  if(!review)return;
  const token=review.binding;
  for(const draft of draftRows(token,true)){
    const product=review.products.find(p=>p.id===draft.serviceId);
    if(!product||product.editions.length!==draft.position)throw Error("Review edition order.");
    verifyDraft(draft);
    const {serviceId,title,summary,key:checksum,position:idx}=draft;
    const format=fulfilService(serviceId,draft.input).filename.split(".").at(-1)!;
    product.editions.push({serviceId,title,summary,checksum,idx,format,path:pathFor(serviceId,idx)});
  }
  return review;
}
export function proposeEdition(serviceId:string,title:string,summary:string,input:string){
  const review=current();
  if(!review?.products.some(p=>p.id===serviceId))throw Error("Direct editions not enabled for this service.");
  return saveEditionDraft(review.binding,serviceId,{title,summary,input});
}
export function editionInput(serviceId:string,index:number){
  const builtIn=editionsFor(serviceId)[index];
  if(builtIn)return builtIn;
  const review=current();
  if(!review)return;
  const draft=draftRows(review.binding,true).find(d=>d.serviceId===serviceId&&d.position===index);
  if(draft)return {title:draft.title,summary:draft.summary,input:draft.input};
}
function validateHistory(review:ReturnType<typeof editionReview>,history:Release[]){
  const counts=new Map<string,number>();
  for(const row of [...history].sort((a,b)=>a.serviceId.localeCompare(b.serviceId)||a.idx-b.idx)){
    const product=review.products.find(p=>p.id===row.serviceId);
    const index=counts.get(row.serviceId)??0;
    if(!product || row.idx!==index || product.editions[index]?.checksum!==row.checksum)
      throw Error("Review edition release history.");
    counts.set(row.serviceId,index+1);
  }
}
function records(binding:string):Release[]{
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='product_releases'").get())return [];
    return db.prepare<[string],Release>("SELECT serviceId,idx,checksum,releasedAt,basis FROM product_releases WHERE binding=? ORDER BY releasedAt,serviceId,idx").all(binding);
  });
}
export function publishedEditions():PublishedEdition[]{
  const review=current();
  if(!review)return [];
  const history=records(review.binding);
  validateHistory(review,history);
  return history.flatMap(row=>{
    const item=review.products.find(p=>p.id===row.serviceId)?.editions[row.idx];
    return item && item.checksum===row.checksum?[{...item,...row}]:[];
  });
}
export function isEditionPublished(serviceId:string,index:number){
  try{return publishedEditions().some(r=>r.serviceId===serviceId&&r.idx===index);}
  catch{return false;}
}

// Explore one initial edition per selected service. A qualified enquiry
// unlocks a second after 48h. Positive settled contribution accelerates
// subsequent releases. Missing costs, reversals or losses stop expansion.
export function releaseBasis(e:ServiceEvidence,count:number,last:number,now:number){
  if([e.requests,e.qualified,e.offers,e.completed,count,last,now].some(n=>!Number.isSafeInteger(n)||n<0) ||
    (e.netCents!==null && (!Number.isSafeInteger(e.netCents)||e.netCents<0)) ||
    e.pending || (e.offers>=10 && !e.completed))return;
  if(e.completed>0){
    if(!Number.isSafeInteger(e.netCents)||e.netCents!<=0)return;
    if(count===0||now-last>=day)return "positive contribution";
  }else if(!count)return "initial trial";
  else if(count===1&&e.qualified>0&&now-last>=2*day)return "qualified demand";
}
export function publishEditions(signals:readonly ServiceEvidence[],now=Date.now()){
  const review=current();
  if(!review)return 0;
  return operationStore(true,db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS product_releases(
      binding TEXT NOT NULL, serviceId TEXT NOT NULL, idx INTEGER NOT NULL, checksum TEXT NOT NULL,
      releasedAt INTEGER NOT NULL, basis TEXT NOT NULL,
      PRIMARY KEY(binding,serviceId,idx), UNIQUE(binding,checksum))`);
    // A damaged or non-contiguous history must never advance the index.
    const history=db.prepare<[string],Release>(
      "SELECT serviceId,idx,checksum,releasedAt,basis FROM product_releases WHERE binding=? ORDER BY serviceId,idx").all(review.binding);
    validateHistory(review,history);
    const prior=db.prepare<[string,string],{n:number;last:number}>(
      "SELECT count(*) n,COALESCE(max(releasedAt),0) last FROM product_releases WHERE binding=? AND serviceId=?");
    const add=db.prepare("INSERT INTO product_releases VALUES(?,?,?,?,?,?)");
    let added=0;
    let accountingVerified:boolean|undefined;
    for(const p of review.products){
      const e=signals.find(s=>s.serviceId===p.id);
      if(!e)continue;
      const {n,last}=prior.get(review.binding,p.id)!;
      const next=p.editions[n];
      const basis=releaseBasis(e,n,last,now);
      if(!basis||!next)continue;
      // Initial trials establish demand without requiring a financial history.
      // Every expansion, including a demand-only second trial, requires
      // reconciled costs and provider usage at the time of publication.
      if(n>0){
        if(accountingVerified===undefined){
          try{accountingVerified=commercialAccountingVerified(growthSnapshot(),now);}
          catch{accountingVerified=false;}
        }
        if(!accountingVerified)continue;
      }
      added+=add.run(review.binding,p.id,n,next.checksum,now,basis).changes;
    }
    return added;
  }).immediate());
}
export function nextEditionBrief(rankedIds:string[]){
  const review=current();
  if(!review)return;
  const active=records(review.binding);
  const pending=new Set(draftRows(review.binding,false).map(row=>row.serviceId));
  for(const id of rankedIds){
    const p=review.products.find(s=>s.id===id);
    if(!p||pending.has(id)||active.filter(e=>e.serviceId===id).length!==p.editions.length)continue;
    return {serviceId:id,issued:p.editions.length};
  }
}
export function editionStatus(id?:string){
  const enabled=current();
  if(!enabled)return {enabled:false,released:0};
  const all=publishedEditions();
  const selected=enabled.products.filter(p=>!id||p.id===id);
  const pending=new Set(draftRows(enabled.binding,false).map(d=>d.serviceId));
  return {enabled:true,released:all.length,templates:selected.map(p=>{
    const items=all.filter(row=>row.serviceId===p.id);
    return {id:p.id,awaitingSellerReview:pending.has(p.id),available:p.editions.length,released:items.length,last:items.at(-1)?.basis,
      ...(id?{editions:items.map(({title,path,releasedAt})=>({title,path,releasedAt}))}:{})};
  }),reachability:"Check the buyer host separately. Releases are not sales."};
}
