import {refreshPlanEvidence} from "./plan-evidence.js";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {readSales,publicSource} from "../sales-store.js";
import {operationStore} from "./commercial-mandate.js";
import {allServices,fulfilService,verifyService} from "./service-catalog.js";
import {serviceMandate} from "./service-mandate.js";
import {matchService} from "./service-discovery.js";
import {products} from "./products/index.js";
import {auditOfferVersions,auditVersion} from "../sales-store.js";
import {saveOfferReviewEvidence,reviewEvidenceFor,type OfferReviewEvidence} from "./offer-review-evidence.js";
import {compareCatalogs} from "../skills/catalog-report.js";
import type Database from "better-sqlite3";

const freshness=30*86400000;
type Decision="test"|"defer"|"reject";
type Evidence={
  experimentId:number;serviceId:string|null;offerVersion:string;hypothesis:string;market:string;channel:string;
  observationId:string|null;kind:string|null;source:string|null;observedAt:number|null;
  evidence:string|null;details:string|null;
};
export type OfferDecision={
  experimentId:number;serviceId:string|null;serviceScope:string|null;decision:Decision;reason:string;nextStep:string;buyer:string;problem:string;
  source:string|null;observedAt:number|null;trigger:string;contact:string;price:string;
  expectedCosts:string;availableSlots:string;sample:string;paymentPath:string;checkedAt:number;
  commitmentAuthorized:false;reviewEvidence?:ReturnType<typeof reviewEvidenceFor>;
};

function sample(id:string|null){
  if(!id){
    const result=compareCatalogs('{"A":100,"B":200}','{"A":125,"C":300}');
    return result.expected.get("A")?.afterCents===125 && result.expected.get("B")?.afterCents===null
      ? "Private example verified · supplier-price-changes.json · "+result.artifact : "";
  }
  // Built-in examples only. Customer input is never copied into an assessment.
  const examples:Record<string,string>={
    "csv-cleanup":"sku,price\nA,10\nA,10\nB,20",
    "feedback-analysis":"rating,feedback\n5,Helpful service\n2,Slow service",
    webvtt:"1\n00:00:01,000 --> 00:00:02,000\nExample",
    calendar:"title,start,end,location\nMeeting,2027-04-01T09:00:00Z,2027-04-01T10:00:00Z,Room",
    sitemap:"https://example.org/one\nhttps://example.org/two",
    "markdown-outline":"# Overview\n## Details",
  };
  const input=products.get(id)?.example??examples[id];
  if(!input)return "";
  try{
    const output=fulfilService(id,input);
    return verifyService(id,input,output) ? "Private example verified · "+output.filename+"\n"+output.content.slice(0,1200) : "";
  }catch{return "";}
}

function validSource(source:string|null){
  try{return !!source && !!publicSource(source);}catch{return false;}
}

function assess(e:Evidence,now:number,approved:readonly string[],samples:Map<string,string>):OfferDecision{
  const id=e.serviceId;
  const service=allServices.find(s=>s.id===id);
  const version=auditVersion(e.offerVersion);
  const usdHypothesis=!id && /(?:USD\s*\$?\s*2[,.]?500|\$\s*2[,.]?500\s*USD)/i.test(e.hypothesis);
  const key=id??"supplier-audit";
  if(!samples.has(key))samples.set(key,sample(id));
  let details:{fit?:string;responseRoute?:string;deadline?:string;budget?:string}={};
  try{details=JSON.parse(e.details??"{}")??{};}catch{}
  const output=samples.get(key)??"";
  const result:OfferDecision={
    experimentId:e.experimentId,serviceId:id,serviceScope:service?.scope??null,decision:"defer",reason:"No current supported buyer request.",
    nextStep:"Find a dated buyer request and confirm scope, price and permission to reply.",
    buyer:e.market,problem:e.evidence??"Unconfirmed",source:e.source,observedAt:e.observedAt,
    trigger:e.kind==="buyer-request" ? "Recorded buyer request"+(details.deadline?" · deadline "+details.deadline:" · deadline unconfirmed")+" · workaround unconfirmed" : "Unconfirmed",
    contact:typeof details.responseRoute==="string"?details.responseRoute:"Unconfirmed",
    price:usdHypothesis?"USD 2,500 hypothesis":service?"AUD "+(service.priceCents/100).toFixed(2):"AUD "+auditOfferVersions[version].amountAud,
    expectedCosts:service ? "Estimated delivery effort · "+service.minutes+" minutes. Cash and labour cost unverified." :
      "Delivery cost and labour unverified.",
    availableSlots:"0 confirmed slots. Check capacity before committing delivery resources.",
    sample:output||"No verified sample available.",
    paymentPath:(id?"Service invoice and bank settlement":"Supplier audit invoice and bank settlement")+" · settlement timing unconfirmed",
    checkedAt:now,commitmentAuthorized:false,
  };
  const proof=e.observationId ? reviewEvidenceFor(e.experimentId,e.observationId,now) : undefined;
  if(proof){
    result.reviewEvidence=proof;
    if(proof.current){
      result.problem=proof.buyerProblem;
      result.trigger=proof.urgency+" · Workaround: "+proof.workaround;
      result.price+=" · recorded price evidence "+proof.price.currency+" "+(proof.price.amountMinor/100).toFixed(2)+" · "+proof.price.source;
      result.expectedCosts=proof.cost.currency+" "+(proof.costFloorMinor/100).toFixed(2)+
        " minimum from recorded cash and labour estimates · "+proof.cost.source;
      result.paymentPath=proof.payment.terms+" · "+proof.payment.source;
    }
  }
  if(usdHypothesis){
    result.decision="reject";
    result.reason="USD 2,500 is unvalidated. Price-list comparison cannot establish savings or margin exposure without validated quantities and costs.";
    result.nextStep="Ask a willing purchasing buyer for quantities, unit costs, a deadline and willingness to pay. Validate scope and delivery cost before proposing a price.";
  }else if(!validSource(e.source)){
    result.reason="The original public source is missing or invalid.";
    result.nextStep="Record the original public HTTPS request.";
  }else if(proof && !proof.current){
    result.reason="The price, cost or payment research is stale. Recheck the evidence.";
    result.nextStep="Refresh the sourced buyer, price, cost and payment evidence.";
  }else if(proof && (proof.price.currency!=="AUD" ||
    proof.price.amountMinor<(service?.priceCents??auditOfferVersions[version].amountCents) ||
    proof.costFloorMinor>(service?.priceCents??auditOfferVersions[version].amountCents))){
    result.reason="Recorded buyer price or cost floor does not support the proposed price.";
    result.nextStep="Confirm willingness to pay and actual delivery costs before testing the price.";
  }else if(id && (!service || !approved.includes(id))){
    result.reason="The service or price lacks current approval.";
    result.nextStep="Review the supported service and price in Settings.";
  }else if(e.observedAt===null || e.observedAt>now || now-e.observedAt>=freshness ||
    (details.deadline && (!Number.isFinite(Date.parse(details.deadline)) || Date.parse(details.deadline)+86400000<=now))){
    result.reason="Buyer evidence is missing, stale or past its deadline.";
    result.nextStep="Recheck the original source and obtain a current response route.";
  }else if(e.kind!=="buyer-request" || !e.source || details.fit!=="supported" ||
    typeof details.responseRoute!=="string" || !details.responseRoute.trim() ||
    (id ? matchService(e.evidence??"",approved)!==id : !/\b(supplier|wholesale|price list|catalogue|inventory)\b/i.test(e.evidence??""))){
    result.reason="The source does not establish a supported request and permitted contact route.";
  }else if(!output){
    result.reason="The delivery sample could not be verified.";
    result.nextStep="Verify a sample against the supported scope before testing.";
  }else{
    result.decision="test";
    result.reason="A dated request fits the supported scope and a private example verifies. Buyer acceptance, costs and capacity remain unconfirmed.";
    result.nextStep="Use the permitted response route to validate the fixed price and input. Confirm costs and slots before committing a Team.";
  }
  return result;
}

function readEvidence(now:number,experimentId?:number):Evidence[]{
  return readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get())return [];
    return db.prepare<[number,number|null,number|null],Evidence>(`
      SELECT t.id experimentId,t.serviceId,t.offerVersion,t.hypothesis,t.market,t.channel,
        o.id observationId,o.kind,o.sourceUrl source,o.recordedAt observedAt,o.evidence,o.details
      FROM demand_experiments t LEFT JOIN demand_observations o ON o.id=(
        SELECT x.id FROM demand_observations x WHERE x.experimentId=t.id
        ORDER BY x.recordedAt DESC,x.rowid DESC LIMIT 1)
      WHERE t.closedAt IS NULL AND t.serviceId IS NOT 'service-template' AND t.startedAt<=?
        AND (? IS NULL OR t.id=?)
    `).all(now,experimentId??null,experimentId??null);
  })??[];
}

// The identity contains the inputs to the decision, never its rendered copy or
// sample artifact. Bump this version when the decision policy changes. Legacy
// hashes cannot match and are reassessed by the scheduler, preserving history.
const identityVersion="offer-decision-v2";
function fingerprintFor(row:Evidence,decision:OfferDecision,mandate:ReturnType<typeof serviceMandate>){
  const service=allServices.find(s=>s.id===row.serviceId);
  const audit=auditOfferVersions[auditVersion(row.offerVersion)];
  let details:{fit?:unknown;responseRoute?:unknown;deadline?:unknown}={};
  try{details=JSON.parse(row.details??"{}")??{};}catch{}
  const proof=decision.reviewEvidence;
  const observationCurrent=row.observedAt!==null && row.observedAt<=decision.checkedAt &&
    decision.checkedAt-row.observedAt<freshness;
  const deadlineCurrent=!details.deadline || (typeof details.deadline==="string" &&
    Number.isFinite(Date.parse(details.deadline)) && Date.parse(details.deadline)+86400000>decision.checkedAt);
  const identity={
    experimentId:row.experimentId,serviceId:row.serviceId,offerVersion:row.offerVersion,
    hypothesis:row.hypothesis,market:row.market,channel:row.channel,
    observation:{id:row.observationId,kind:row.kind,source:row.source,at:row.observedAt,
      evidence:row.evidence,fit:details.fit,responseRoute:details.responseRoute,deadline:details.deadline,
      current:observationCurrent,deadlineCurrent},
    offer:service
      ? {id:service.id,priceCents:service.priceCents,minutes:service.minutes,scope:service.scope,inputGuide:service.inputGuide}
      : {version:row.offerVersion,amountCents:audit.amountCents,rowLimit:audit.rowLimit},
    approval:row.serviceId ? {version:mandate.version,approved:mandate.ids.includes(row.serviceId)} : null,
    review:proof ? {observationId:proof.observationId,observedAt:proof.observedAt,
      buyerProblem:proof.buyerProblem,urgency:proof.urgency,workaround:proof.workaround,
      price:{currency:proof.price.currency,amountMinor:proof.price.amountMinor,source:proof.price.source},
      cost:{currency:proof.cost.currency,cashMinor:proof.cost.cashMinor,labourMinutes:proof.cost.labourMinutes,
        hourlyMinor:proof.cost.hourlyMinor,source:proof.cost.source},
      payment:{terms:proof.payment.terms,source:proof.payment.source},current:proof.current} : null,
    outcome:decision.decision
  };
  return identityVersion+":"+createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

// Accept evidence only for the latest open experiment observation. A later
// observation invalidates this snapshot automatically.
export function recordOfferReviewEvidence(experimentId:number,e:OfferReviewEvidence,now=Date.now()){
  if(!Number.isSafeInteger(now) || now<=0 || !Number.isSafeInteger(experimentId) || experimentId<1)
    throw Error("Invalid review.");
  const row=readEvidence(now,experimentId)[0];
  if(!row?.observationId || row.observationId!==e.observationId || row.observedAt===null ||
    e.observedAt<row.observedAt || e.observedAt>now || now-e.observedAt>=freshness)
    throw Error("Review the current observation.");
  saveOfferReviewEvidence(experimentId,e);
}

// The scheduler records changes only. Replays keep the original decision identity
// and time. These records authorize a validation test only and convey no funds.
export function refreshOfferDecisions(now:number){
  if(!Number.isSafeInteger(now)||now<=0)throw Error("Invalid review time.");
  const rows=readEvidence(now);
  if(!rows.length){refreshPlanEvidence(now);return;}
  const mandate=serviceMandate(),samples=new Map<string,string>();
  const decisions=rows.map(row=>{
    const decision=assess(row,now,mandate.ids,samples);
    const fingerprint=fingerprintFor(row,decision,mandate);
    return {decision,fingerprint};
  });
  operationStore(true,db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS offer_validation(
      id INTEGER PRIMARY KEY,experimentId INTEGER NOT NULL,fingerprint TEXT NOT NULL,decision TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS offer_validation_scope ON offer_validation(experimentId,id DESC);`);
    db.transaction(()=>{
      const latest=db.prepare<[number],{fingerprint:string;at:number}>(
        "SELECT fingerprint,at FROM offer_validation WHERE experimentId=? ORDER BY id DESC LIMIT 1");
      const insert=db.prepare("INSERT INTO offer_validation(experimentId,fingerprint,decision,at) VALUES(?,?,?,?)");
      for(const {decision,fingerprint} of decisions){
        const prior=latest.get(decision.experimentId);
        if(prior?.fingerprint!==fingerprint && (!prior || prior.at<=now))
          insert.run(decision.experimentId,fingerprint,JSON.stringify(decision),now);
      }
    }).immediate();
  });
  refreshPlanEvidence(now);
}

export function offerDecisionPage(offset=0,experimentId?:number){
  if(!Number.isSafeInteger(offset)||offset<0 || (experimentId!==undefined&&(!Number.isSafeInteger(experimentId)||experimentId<1)))throw Error("Invalid page.");
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {items:[] as OfferDecision[],total:0};
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='offer_validation'").get())return {items:[] as OfferDecision[],total:0};
    const total=experimentId===undefined
      ? db.prepare<[],number>("SELECT count(DISTINCT experimentId) FROM offer_validation").pluck().get()??0
      : db.prepare<[number],number>("SELECT count(*) FROM offer_validation WHERE experimentId=?").pluck().get(experimentId)??0;
    const rows=db.prepare<{scope:number|null;offset:number},{decision:string}>(`SELECT v.decision FROM offer_validation v
      WHERE (@scope IS NOT NULL AND v.experimentId=@scope) OR (@scope IS NULL AND
        v.id=(SELECT max(w.id) FROM offer_validation w WHERE w.experimentId=v.experimentId))
      ORDER BY v.id DESC LIMIT 20 OFFSET @offset`).all({scope:experimentId??null,offset});
    return {items:rows.map(r=>JSON.parse(r.decision) as OfferDecision),total};
  });
}

// Consumers must re-read the source and current service approval. A changed,
// expired or withdrawn observation cannot authorise a test until the scheduler
// records its new decision. This interface never grants delivery or spend.
export function offerDecisionFor(experimentId:number,now=Date.now()):OfferDecision|undefined{
  if(!Number.isSafeInteger(experimentId)||experimentId<1||!Number.isSafeInteger(now)||
    !existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  const row=readEvidence(now,experimentId)[0];
  if(!row)return;
  const mandate=serviceMandate();
  const decision=assess(row,now,mandate.ids,new Map());
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='offer_validation'").get())return;
    const saved=db.prepare<[number],{decision:string;fingerprint:string}>(
      "SELECT decision,fingerprint FROM offer_validation WHERE experimentId=? ORDER BY id DESC LIMIT 1").get(experimentId);
    return saved?.fingerprint===fingerprintFor(row,decision,mandate) ? JSON.parse(saved.decision) as OfferDecision : undefined;
  });
}

// Read-only context for distribution decisions. The validation must still match
// the latest observation, freshness window and current service approval.
export function offerChannelContextFor(experimentId:number,now=Date.now()){
  const decision=offerDecisionFor(experimentId,now);
  if(!decision)return;
  const row=readEvidence(now,experimentId)[0];
  if(row)return {decision,serviceId:row.serviceId,channel:row.channel};
}

// Owner review is always bound to the latest open observation, even when a
// scheduled decision has not yet been refreshed.
export function offerReviewContext(experimentId:number,now=Date.now()){
  if(!Number.isSafeInteger(experimentId) || experimentId<1)throw Error("Choose a valid experiment.");
  const row=readEvidence(now,experimentId)[0];
  if(!row?.observationId || row.observedAt===null)throw Error("Review a current observation.");
  return {experimentId,observationId:row.observationId,observedAt:row.observedAt,
    source:row.source,buyer:row.market,problem:row.evidence,kind:row.kind,
    reviewEvidence:reviewEvidenceFor(experimentId,row.observationId,now)};
}

// Proposal evidence belongs to the quoted buyer. Read it through the caller's
// sales connection so the buyer and observation share the proposal snapshot.
export function buyerOfferReviewContext(db:Database.Database,experimentId:number,leadId:string,now:number){
  if(!Number.isSafeInteger(experimentId) || experimentId<1)throw Error("Choose a valid experiment.");
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get() ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_observations'").get())return null;
  const row=db.prepare<[string,number,number],{observationId:string;observedAt:number;source:string|null;
    buyer:string;problem:string|null;kind:string|null}>(`
    SELECT o.id observationId,o.recordedAt observedAt,o.sourceUrl source,t.market buyer,o.evidence problem,o.kind
    FROM demand_experiments t JOIN demand_observations o ON o.experimentId=t.id
    WHERE o.leadId=? AND t.id=? AND t.startedAt<=? AND t.closedAt IS NULL AND t.serviceId IS NOT 'service-template'
    ORDER BY o.recordedAt DESC,o.rowid DESC LIMIT 1
  `).get(leadId,experimentId,now);
  if(!row || row.observedAt>now)return null;
  return {experimentId,...row,reviewEvidence:reviewEvidenceFor(experimentId,row.observationId,now)};
}

export function offerReviewObservations(offset=0,now=Date.now()){
  if(!Number.isSafeInteger(offset) || offset<0)throw Error("Choose a valid page.");
  const rows=readEvidence(now).filter(r=>r.observationId!==null && r.observedAt!==null)
    .sort((a,b)=>(b.observedAt??0)-(a.observedAt??0) || b.experimentId-a.experimentId);
  return {total:rows.length,items:rows.slice(offset,offset+20).map(r=>({
    experimentId:r.experimentId,observationId:r.observationId,observedAt:r.observedAt,
    source:r.source,buyer:r.market,problem:r.evidence
  }))};
}
