import {createHash,randomUUID} from "node:crypto";
import type Database from "better-sqlite3";
import {readSales} from "../sales-store.js";
import {allServices,fulfilService,verifyService,validateServiceInput} from "./service-catalog.js";
import {checkEditionOutput} from "./service-quotes.js";
import {beginServiceGeneration,downloadServiceOrder,finishServiceGenerationClaim,paidResult,preflight,
  holdServiceGenerationClaim,safeGenerationFailureReason,serviceOrderReferenceForToken,serviceOrders,verifiedOutput,type RecordRow} from "./service-orders.js";
import {serviceGenerationForOrder,verifiedServiceGenerationArtifact,type ServiceGenerationClaim} from "./service-generation.js";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
type Correction={id:string;reference:string;requestKey:string;version:number;message:string;requestedAt:number;
  state:string;input:string|null;output:string|null;checksum:string|null;releasedAt:number|null;transmittedAt:number|null;
  generationJobId:string|null;generationAttemptId:string|null};
function schema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS buyer_corrections(
    id TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES service_orders(reference),
    requestKey TEXT NOT NULL, version INTEGER NOT NULL, message TEXT NOT NULL, requestedAt INTEGER NOT NULL,
    state TEXT NOT NULL, input TEXT, output TEXT, checksum TEXT, releasedAt INTEGER, transmittedAt INTEGER,
    generationJobId TEXT,generationAttemptId TEXT,
    UNIQUE(reference,requestKey), UNIQUE(reference,version));
    CREATE TABLE IF NOT EXISTS buyer_delivery_acceptance(
      reference TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(reference,version));`);
  const columns=db.prepare<[],{name:string}>("PRAGMA table_info(buyer_corrections)").all();
  if(!columns.some(column=>column.name==="generationJobId"))db.exec("ALTER TABLE buyer_corrections ADD COLUMN generationJobId TEXT");
  if(!columns.some(column=>column.name==="generationAttemptId"))db.exec("ALTER TABLE buyer_corrections ADD COLUMN generationAttemptId TEXT");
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
function originalAvailable(db:Database.Database,row:RecordRow){
  preflight(db,row);
  if(row.review || !row.output || hash(row.output)!==row.checksum)throw Error("Original unavailable.");
}
function checkExpiry(row:RecordRow){
  if(Date.now()>=row.issuedAt+90*86400000)throw Error("Unavailable.");
}
export function buyerStatus(token:string){
  const {reference,order}=authenticate(token);
  const correction=readSales(db=>latest(db,reference));
  const currentCorrection=readSales(db=>released(db,reference));
  const version=currentCorrection?.version??1;
  const generation=readSales(db=>serviceGenerationForOrder(db,reference));
  const currentAttempt=generation?.attempts.filter(attempt=>attempt.version===version &&
    attempt.correctionId===(version===1?null:currentCorrection?.id)).at(-1);
  const latestAttempt=generation?.attempts.at(-1);
  const correctionUnderReview=correction?.state==="requested" && !!latestAttempt && latestAttempt.version>version &&
    (latestAttempt.state==="failed" || latestAttempt.state==="held" || generation?.state==="needs_review");
  const accepted=readSales(db=>exists(db,"buyer_delivery_acceptance") &&
    !!db.prepare("SELECT 1 FROM buyer_delivery_acceptance WHERE reference=? AND version=?").get(reference,version));
  let permitted=false;
  if(order.paid && order.ready && !order.review){
    try{
      permitted=paidResult(reference,(db,row)=>{
        const current=released(db,reference);
        if(current)correctedFile(db,row,current); else verifiedOutput(db,row);
        return true;
      });
    }catch{ /* Rights or output require review. */ }
  }
  return {
    service:allServices.find(s=>s.id===order.serviceId)?.name??"Agreed deliverable",
    payment:order.paymentState, processing:correctionUnderReview?"review":order.productionState,
    availability:order.reversed || order.review || (order.paid && order.ready && !permitted)?"suspended":permitted?"available":"pending",
    correction:correction?.state??"none",
    acceptance:accepted || order.accepted?"accepted":"pending",
    support:correction?.state==="requested"?"open":"no open request",version,
    generation:generation?{jobId:generation.jobId,state:correctionUnderReview?"needs_review":currentAttempt?.state??generation.state,
      attemptId:correctionUnderReview?null:currentAttempt?.id??null,
      attempt:correctionUnderReview?latestAttempt?.number??0:currentAttempt?.number??0,contractHash:generation.contractHash,
      objective:generation.objective,
      acceptedInputHash:currentAttempt?.acceptedInputHash??generation.acceptedInputHash,
      artifactChecksum:currentAttempt?.artifactChecksum??null,
      requiredOutput:generation.contract?.output??null,deadline:generation.contract?.deadline??null}:null,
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
  if(req.approved!==true || typeof req.input!=="string" ||
    typeof req.evidence!=="string" || !req.evidence.trim() || req.evidence.length>1000)throw Error("Confirm correction rights and verification.");
  const prepared=paidResult(req.reference,(db,row)=>{
    if(row.experimentId!==req.business)throw Error("Wrong Business.");
    preflight(db,row);
    originalAvailable(db,row);
    schema(db);
    const correction=db.prepare<[string,string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? AND id=?").get(req.reference,req.id);
    if(!correction)throw Error("Unknown correction.");
    if(correction.state==="released"){
      if(correction.input!==req.input)throw Error("Correction changed.");
      return {released:true as const,version:correction.version};
    }
    if(correction.state!=="requested" || row.review)throw Error("Correction is not eligible.");
    return {claim:beginServiceGeneration(db,row,{input:req.input,version:correction.version,correctionId:correction.id}) as ServiceGenerationClaim,
      version:correction.version};
  });
  if("released" in prepared)return prepared;
  const claim=prepared.claim;
  if(claim.status!=="claimed")throw Error("Correction generation is already claimed.");
  try{
    const result=paidResult(req.reference,(db,row)=>{
      try{
        if(row.experimentId!==req.business)throw Error("Wrong Business.");
        const edition=preflight(db,row);
        originalAvailable(db,row);
        schema(db);
        const correction=db.prepare<[string,string],Correction>("SELECT * FROM buyer_corrections WHERE reference=? AND id=?").get(req.reference,req.id);
        if(!correction || correction.version!==prepared.version || correction.state!=="requested" || row.review)
          throw Error("Correction is not eligible.");
        validateServiceInput(row.serviceId,req.input);
        const output=fulfilService(row.serviceId,req.input);
        if(!verifyService(row.serviceId,req.input,output))throw Error("Correction failed verification.");
        if(edition)checkEditionOutput(row.serviceId,edition,output);
        const json=JSON.stringify(output),checksum=hash(json);
        db.prepare(`UPDATE buyer_corrections SET state='released',input=?,output=?,checksum=?,releasedAt=?,
          generationJobId=?,generationAttemptId=? WHERE id=? AND state='requested'`)
          .run(req.input,json,checksum,Date.now(),claim.jobId,claim.attemptId,req.id);
        db.exec("CREATE TABLE IF NOT EXISTS buyer_correction_reviews(id TEXT PRIMARY KEY,evidence TEXT NOT NULL,at INTEGER NOT NULL)");
        db.prepare("INSERT INTO buyer_correction_reviews VALUES(?,?,?)").run(req.id,req.evidence.trim(),Date.now());
        finishServiceGenerationClaim(db,claim,"verified",checksum,null);
        return {released:true as const,version:correction.version};
      }catch(error){
        finishServiceGenerationClaim(db,claim,"needs_review",null,"correction_verification_failed",undefined,
          safeGenerationFailureReason(error));
        return {error:error instanceof Error?error.message:"Correction failed."};
      }
    });
    if("error" in result)throw Error(result.error);
    return result;
  }catch(error){
    holdServiceGenerationClaim(claim,"correction_authority_or_settlement_changed",safeGenerationFailureReason(error));
    throw error;
  }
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
  if(c.generationJobId && (!c.generationAttemptId || !verifiedServiceGenerationArtifact(db,{reference:row.reference,
    jobId:c.generationJobId,version:c.version,correctionId:c.id,contractHash:row.contractHash,
    acceptedInputHash:hash(c.input),artifactChecksum:c.checksum,attemptId:c.generationAttemptId})))
    throw Error("Correction generation evidence changed.");
  const file=JSON.parse(c.output) as ReturnType<typeof fulfilService>;
  if(!verifyService(row.serviceId,c.input,file))throw Error("Correction unavailable.");
  if(edition)checkEditionOutput(row.serviceId,edition,file);
  return file;
}
export function downloadBuyerOrder(token:string){
  const {reference}=authenticate(token);
  const correction=readSales(db=>released(db,reference));
  if(!correction)return downloadServiceOrder(token);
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
    checkExpiry(row); originalAvailable(db,row); schema(db);
    const current=released(db,reference);
    const expected=current?.version??1;
    if(version!==expected || !(expected===1?row.transmittedAt:current?.transmittedAt))throw Error("Delivery required.");
    db.prepare("INSERT OR IGNORE INTO buyer_delivery_acceptance VALUES(?,?,?)").run(reference,expected,Date.now());
    return {accepted:true};
  });
}
