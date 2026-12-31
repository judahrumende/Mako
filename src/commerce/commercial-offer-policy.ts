import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";

const has=(db:import("better-sqlite3").Database,name:string)=>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
type Experiment={variable:string};
type DraftExperiment={variable:string;corrective?:{id:string;trialId:number;status:string;startedAt:number;endsAt:number}};

// Enforce only the scoped safety hold. Accepted orders and fulfilment remain
// available through their existing authority and settlement checks.
export function assertBusinessOfferReview(trialId:number){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  operationStore(false,db=>{
    if(!has(db,"commercial_offer_holds") || !has(db,"discovery_trial_bindings"))return;
    const held=db.prepare(`SELECT 1 FROM commercial_offer_holds h JOIN discovery_trial_bindings b
      ON b.businessId=h.businessId WHERE b.trialId=? AND b.enabled=1`).get(trialId);
    if(held)throw Error("This Business has a delivery issue. Review the affected order before new offers.");
  });
}

/** Read a day's single approved experiment when preparing a new draft.
 * Existing drafts and accepted terms are never rewritten. */
export function commercialDraftVariant(trialId:number,now=Date.now()){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return null;
  return operationStore(false,db=>{
    if(!has(db,"commercial_experiments") || !has(db,"discovery_trial_bindings"))return null;
    const day=new Date(now).toISOString().slice(0,10);
    const row=db.prepare<[number,string],{body:string}>(`SELECT e.body FROM commercial_experiments e
      JOIN discovery_trial_bindings b ON b.businessId=e.businessId
      WHERE b.trialId=? AND b.enabled=1 AND e.day=?
        AND NOT EXISTS(SELECT 1 FROM commercial_experiment_stops s WHERE s.businessId=e.businessId AND s.day=e.day)`)
      .get(trialId,day);
    if(!row)return null;
    const variable=(JSON.parse(row.body) as Experiment).variable;
    return variable==="message" || variable==="next step"?variable:null;
  });
}

/** The exact selected corrective record that will be stamped onto a new proposal. */
export function commercialDraftExperiment(trialId:number,now=Date.now()):
  {state:"selected";id:string;variable:"message"|"next step"}|{state:"held"}|null{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return null;
  return operationStore(false,db=>{
    if(!has(db,"commercial_experiments") || !has(db,"discovery_trial_bindings"))return null;
    const row=db.prepare<[number,string],{body:string}>(`SELECT e.body FROM commercial_experiments e
      JOIN discovery_trial_bindings b ON b.businessId=e.businessId
      WHERE b.trialId=? AND b.enabled=1 AND e.day<=?
        AND NOT EXISTS(SELECT 1 FROM commercial_experiment_stops s WHERE s.businessId=e.businessId AND s.day=e.day)
      ORDER BY e.day DESC LIMIT 1`).get(trialId,new Date(now).toISOString().slice(0,10));
    if(!row)return null;
    const experiment=JSON.parse(row.body) as DraftExperiment;
    const c=experiment.corrective;
    if(c)return c.trialId===trialId && c.status==="selected" && Number.isSafeInteger(c.startedAt) && Number.isSafeInteger(c.endsAt) &&
      c.startedAt<=now && now<c.endsAt && c.id &&
      (experiment.variable==="message"||experiment.variable==="next step")
      ?{state:"selected",id:c.id,variable:experiment.variable}:{state:"held"};
    return null;
  });
}
