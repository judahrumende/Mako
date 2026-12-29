import {createHash,randomUUID} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales} from "../sales-store.js";
import {allServices,fulfilService,verifyService,validateServiceInput} from "./service-catalog.js";
import {checkEditionOutput} from "./service-quotes.js";
import {downloadExistingBuyerOrder,paidResult,preflight,serviceOrderReferenceForToken,serviceOrders,verifiedOutput,type RecordRow} from "./service-orders.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
type Correction={id:string;reference:string;requestKey:string;version:number;message:string;requestedAt:number;
  state:string;input:string|null;output:string|null;checksum:string|null;releasedAt:number|null;transmittedAt:number|null};
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS buyer_corrections(
    id TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES service_orders(reference),
    requestKey TEXT NOT NULL, version INTEGER NOT NULL, message TEXT NOT NULL, requestedAt INTEGER NOT NULL,
    state TEXT NOT NULL, input TEXT, output TEXT, checksum TEXT, releasedAt INTEGER, transmittedAt INTEGER,
    UNIQUE(reference,requestKey), UNIQUE(reference,version));
    CREATE TABLE IF NOT EXISTS buyer_delivery_acceptance(
      reference TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(reference,version));`);
}
function exists(db:Database.Database,name:string){
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function latest(db:Database.Database,reference:string){
  if(!exists(db,"buyer_corrections"))return undefined;
  return db.prepare<[string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? ORDER BY version DESC LIMIT 1").get(reference);
}
function released(db:Database.Database,reference:string){
  if(!exists(db,"buyer_corrections"))return undefined;
  return db.prepare<[string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? AND state='released' ORDER BY version DESC LIMIT 1").get(reference);
}
function authenticate(token:string){
  const reference=serviceOrderReferenceForToken(token);
  const order=reference && serviceOrders().find(o=>o.reference===reference);
  if(!order || !reference || Date.now()>=order.issuedAt+90*86400000)throw Error("Unavailable.");
  return {reference,order};
}
function originalAvailable(db:Database.Database,row:RecordRow,allowDeliveredContinuation=false){
  preflight(db,row,false,allowDeliveredContinuation);
  if(row.review || !row.output || hash(row.output)!==row.checksum)throw Error("Original unavailable.");
}
function checkExpiry(row:RecordRow){
  if(Date.now()>=row.issuedAt+90*86400000)throw Error("Unavailable.");
}
export function buyerStatus(token:string){
  const {reference,order}=authenticate(token);
  const correction=readSales(db=>latest(db,reference));
  const version=readSales(db=>released(db,reference)?.version)??1;
  const accepted=readSales(db=>exists(db,"buyer_delivery_acceptance") &&
    !!db.prepare("SELECT 1 FROM buyer_delivery_acceptance WHERE reference=? AND version=?").get(reference,version));
  let permitted=false;
  if(order.paid && order.ready && !order.review){
    try{
      permitted=paidResult(reference,(db,row)=>{
        const current=released(db,reference);
        if(current)correctedFile(db,row,current); else verifiedOutput(db,row,true);
        return true;
      });
    }catch{ /* Rights or output require review. */ }
  }
  return {
    service:allServices.find(s=>s.id===order.serviceId)?.name??"Agreed deliverable",
    payment:order.paymentState, processing:order.productionState,
    availability:order.reversed || order.review || (order.paid && order.ready && !permitted)?"suspended":permitted?"available":"pending",
    correction:correction?.state??"none",
    acceptance:accepted || order.accepted?"accepted":"pending",
    support:correction?.state==="requested"?"open":"no open request",version,
    ...(order.milestones ? {hasMilestones:true} : {})
  };
}
export function requestBuyerCorrection(token:string,key:unknown,message:unknown){
  const {reference}=authenticate(token);
  if(typeof key!=="string" || !/^[a-zA-Z0-9-]{16,80}$/.test(key) ||
    typeof message!=="string" || !message.trim() || message.length>2000)throw Error("Invalid request.");
  return paidResult(reference,(db,row)=>{
    checkExpiry(row); originalAvailable(db,row);
    schema(db);
    const previous=db.prepare<[string,string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? AND requestKey=?").get(reference,key);
    if(previous){
      if(previous.message!==message.trim())throw Error("Request changed.");
      return {received:true};
    }
    const last=latest(db,reference);
    if(!row.transmittedAt || last?.state==="requested" ||
      (last?.state==="released" && !last.transmittedAt))throw Error("Delivery or open request requires review.");
    db.prepare("INSERT INTO buyer_corrections(id,reference,requestKey,version,message,requestedAt,state) VALUES(?,?,?,?,?,?,'requested')")
      .run(randomUUID(),reference,key,(last?.version??1)+1,message.trim(),Date.now());
    return {received:true};
  });
}
// Owner review is scoped to the exact order and Business trial. Approval
// attests the correction input is authorised for the originally agreed scope.
export function releaseBuyerCorrection(req:{reference:string;business:number;id:string;approved:boolean;input:string;evidence:string}){
  if(req.approved!==true || typeof req.input!=="string" || Buffer.byteLength(req.input)>65536 ||
    typeof req.evidence!=="string" || !req.evidence.trim() || req.evidence.length>1000)throw Error("Confirm correction rights and verification.");
  return paidResult(req.reference,(db,row)=>{
    if(row.experimentId!==req.business)throw Error("Wrong Business.");
    const edition=preflight(db,row);
    originalAvailable(db,row);
    schema(db);
    const correction=db.prepare<[string,string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? AND id=?").get(req.reference,req.id);
    if(!correction)throw Error("Unknown correction.");
    if(correction.state==="released"){
      if(correction.input!==req.input)throw Error("Correction changed.");
      return {released:true,version:correction.version};
    }
    if(correction.state!=="requested" || row.review)throw Error("Correction is not eligible.");
    validateServiceInput(row.serviceId,req.input);
    const output=fulfilService(row.serviceId,req.input);
    if(!verifyService(row.serviceId,req.input,output))throw Error("Correction failed verification.");
    if(edition)checkEditionOutput(row.serviceId,edition,output);
    const json=JSON.stringify(output);
    db.prepare("UPDATE buyer_corrections SET state='released',input=?,output=?,checksum=?,releasedAt=? WHERE id=? AND state='requested'")
      .run(req.input,json,hash(json),Date.now(),req.id);
    db.exec("CREATE TABLE IF NOT EXISTS buyer_correction_reviews(id TEXT PRIMARY KEY,evidence TEXT NOT NULL,at INTEGER NOT NULL)");
    db.prepare("INSERT INTO buyer_correction_reviews VALUES(?,?,?)").run(req.id,req.evidence.trim(),Date.now());
    return {released:true,version:correction.version};
  });
}
export function buyerCorrectionQueue(){
  return readSales(db=>!exists(db,"buyer_corrections")?[]:
    db.prepare<[],{id:string;reference:string;business:number;version:number;message:string;state:string}>(`
      SELECT c.id,c.reference,o.experimentId business,c.version,c.message,c.state
      FROM buyer_corrections c JOIN service_orders o ON o.reference=c.reference
      ORDER BY c.requestedAt DESC LIMIT 100`).all())??[];
}
function correctedFile(db:Database.Database,row:RecordRow,c:Correction){
  const edition=preflight(db,row);
  if(!c.input || !c.output || hash(c.output)!==c.checksum)throw Error("Correction unavailable.");
  const file=JSON.parse(c.output) as ReturnType<typeof fulfilService>;
  if(!verifyService(row.serviceId,c.input,file))throw Error("Correction unavailable.");
  if(edition)checkEditionOutput(row.serviceId,edition,file);
  return file;
}
export function downloadBuyerOrder(token:string){
  const {reference}=authenticate(token);
  const correction=readSales(db=>released(db,reference));
  if(!correction)return downloadExistingBuyerOrder(token);
  return paidResult(reference,(db,row)=>{
    checkExpiry(row);
    const current=released(db,reference);
    if(!current || current.id!==correction.id || current.state!=="released")throw Error("Retry.");
    const file=correctedFile(db,row,current);
    return {file,complete(){
      paidResult(reference,(db,row)=>{
        checkExpiry(row);
        const saved=released(db,reference);
        if(!saved || saved.id!==current.id || saved.checksum!==current.checksum)throw Error("Retry.");
        correctedFile(db,row,saved);
        db.prepare("UPDATE buyer_corrections SET transmittedAt=COALESCE(transmittedAt,?) WHERE id=?").run(Date.now(),saved.id);
      });
    }};
  });
}
export function acceptBuyerDelivery(token:string,version:unknown){
  const {reference}=authenticate(token);
  return paidResult(reference,(db,row)=>{
    checkExpiry(row); originalAvailable(db,row,true); schema(db);
    const current=released(db,reference);
    const expected=current?.version??1;
    if(version!==expected || !(expected===1?row.transmittedAt:current?.transmittedAt))throw Error("Delivery required.");
    db.prepare("INSERT OR IGNORE INTO buyer_delivery_acceptance VALUES(?,?,?)").run(reference,expected,Date.now());
    return {accepted:true};
  });
}
