import {createHash} from "node:crypto";
import {operationStore,commercialMandate} from "./commercial-mandate.js";
import {fulfilService,verifyService} from "./service-catalog.js";
import {isEditionGrantCurrent} from "./edition-publication.js";
import {editionsFor,type ProductEdition} from "./product-editions.js";

type Draft=ProductEdition & {serviceId:string;key:string;digest:string;position:number|null};
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
function validate(serviceId:string,edition:ProductEdition){
  const file=fulfilService(serviceId,edition.input);
  if(!verifyService(serviceId,edition.input,file))throw Error("Unverified edition.");
  const digest=hash(file.content);
  const key=hash(JSON.stringify([serviceId,edition.title,edition.summary,edition.input,file.mime,file.filename,digest]));
  return {key,digest,file};
}
export function draftRows(binding:string,approved:boolean){
  if(!commercialMandate())return [];
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='edition_drafts'").get())return [];
    return db.prepare<[string],Draft>(`SELECT * FROM edition_drafts WHERE binding=? AND position IS ${approved?"NOT":""} NULL ORDER BY position,rowid`).all(binding);
  });
}
export function saveEditionDraft(binding:string,serviceId:string,edition:ProductEdition){
  const {title,summary,input}=edition;
  if(![title,summary,input].every(s=>typeof s==="string"&&s.trim().length&&!/[\p{Cf}\p{Cs}\x00-\x09\x0b-\x1f\x7f-\x9f]/u.test(s))||
    title.length>100||summary.length>420||input.length>12000||/[<>\n]/.test(title+summary))
    throw Error("Provide a short plain title, summary and original input.");
  const {key,digest}=validate(serviceId,edition);
  if(editionsFor(serviceId).some(e=>e.title.toLowerCase()===title.toLowerCase()||validate(serviceId,e).digest===digest))
    throw Error("Duplicate built-in edition.");
  return operationStore(true,db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS edition_drafts(
      binding TEXT NOT NULL,serviceId TEXT NOT NULL,key TEXT NOT NULL,digest TEXT NOT NULL,
      title TEXT NOT NULL,summary TEXT NOT NULL,input TEXT NOT NULL,position INTEGER,
      PRIMARY KEY(binding,key),UNIQUE(binding,digest),UNIQUE(binding,serviceId,position),
      UNIQUE(binding,serviceId,title COLLATE NOCASE))`);
    const existing=db.prepare("SELECT position FROM edition_drafts WHERE binding=? AND key=?").get(binding,key);
    if(!existing){
      if(db.prepare("SELECT 1 FROM edition_drafts WHERE binding=? AND serviceId=? AND position IS NULL").get(binding,serviceId))
        throw Error("A draft is already awaiting seller review.");
      db.prepare("INSERT INTO edition_drafts VALUES(?,?,?,?,?,?,?,NULL)").run(binding,serviceId,key,digest,title,summary,input);
    }
    return {key,serviceId,privateDraft:true,requiresSellerReview:true};
  }).immediate());
}
export function decideDraft(binding:string,key:string,approve:boolean){
  operationStore(true,db=>db.transaction(()=>{
    const row=db.prepare<[string,string],Draft>("SELECT * FROM edition_drafts WHERE binding=? AND key=? AND position IS NULL").get(binding,key);
    if(!row)throw Error("Draft unavailable.");
    if(!approve){
      db.prepare("DELETE FROM edition_drafts WHERE binding=? AND key=?").run(binding,key);
      return;
    }
    if(!isEditionGrantCurrent(binding))throw Error("Current seller grant required.");
    const verified=validate(row.serviceId,row);
    if(verified.key!==key || verified.digest!==row.digest)throw Error("Draft content changed.");
    const n=db.prepare("SELECT count(*) FROM edition_drafts WHERE binding=? AND serviceId=? AND position IS NOT NULL").pluck().get(binding,row.serviceId) as number;
    db.prepare("UPDATE edition_drafts SET position=? WHERE binding=? AND key=?").run(editionsFor(row.serviceId).length+n,binding,key);
  }).immediate());
}
export function verifyDraft(row:Draft){
  const verified=validate(row.serviceId,row);
  if(verified.key!==row.key || verified.digest!==row.digest)throw Error("Approved draft changed.");
}
