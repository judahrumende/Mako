import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {publicSource} from "../sales-store.js";
import {operationStore} from "./commercial-mandate.js";

export type OfferReviewEvidence={
  observationId:string;observedAt:number;buyerProblem:string;urgency:string;workaround:string;
  price:{currency:"AUD"|"USD";amountMinor:number;source:string};
  cost:{currency:"AUD"|"USD";cashMinor:number;labourMinutes:number;hourlyMinor:number;source:string};
  payment:{terms:string;source:string};
};
const day=86400000;
const validText=(v:unknown)=>typeof v==="string" && !!v.trim() && v.length<=1000;
const minor=(v:unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>=0 && v<=100000000;
function validate(e:OfferReviewEvidence){
  if(!e || ![e.observationId,e.buyerProblem,e.urgency,e.workaround,e.payment?.terms].every(validText) ||
    !Number.isSafeInteger(e.observedAt) || e.observedAt<=0 ||
    !e.price || !e.cost || !e.payment || !["AUD","USD"].includes(e.price.currency) ||
    e.cost.currency!==e.price.currency || !minor(e.price.amountMinor) || !e.price.amountMinor ||
    !minor(e.cost.cashMinor) || !minor(e.cost.labourMinutes) || !minor(e.cost.hourlyMinor))
    throw Error("Provide complete evidence in one currency.");
  for(const source of [e.price.source,e.cost.source,e.payment.source])publicSource(source);
  const floor=e.cost.cashMinor+Math.ceil(e.cost.labourMinutes*e.cost.hourlyMinor/60);
  if(!Number.isSafeInteger(floor))throw Error("Invalid cost floor.");
  return floor;
}

// Records a sourced, owner-supplied research snapshot. It conveys no authority
// to send, spend, publish or commit a Team.
export function saveOfferReviewEvidence(experimentId:number,e:OfferReviewEvidence){
  validate(e);
  operationStore(true,db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS offer_review_evidence(
      id INTEGER PRIMARY KEY,experimentId INTEGER NOT NULL,observationId TEXT NOT NULL,evidence TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS offer_review_evidence_scope ON offer_review_evidence(experimentId,observationId,id DESC);`);
    db.prepare("INSERT INTO offer_review_evidence(experimentId,observationId,evidence) VALUES(?,?,?)")
      .run(experimentId,e.observationId,JSON.stringify(e));
  });
}
export function reviewEvidenceFor(experimentId:number,observationId:string,now:number){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='offer_review_evidence'").get())return;
    const row=db.prepare<[number,string],{evidence:string}>(
      "SELECT evidence FROM offer_review_evidence WHERE experimentId=? AND observationId=? ORDER BY id DESC LIMIT 1"
    ).get(experimentId,observationId);
    if(!row)return;
    const e=JSON.parse(row.evidence) as OfferReviewEvidence;
    const costFloorMinor=validate(e);
    return {...e,costFloorMinor,current:e.observedAt<=now && now-e.observedAt<30*day};
  });
}
