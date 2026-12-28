import type Database from "better-sqlite3";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../fleet-paths.js";
import {matchService} from "./service-match.js";
import {allServices} from "./service-catalog.js";
import {digest,publicSource,readSales} from "../sales-store.js";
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

// Only an original provider message can support this narrow direct route.
// Sales owns the organisation link. The Owner's observation text, a copied
// public request and a domain name alone cannot establish a buying occasion.
export function sourcedOfferEvidence(observationId:string, now:number) {
  return readSales(db => sourcedOfferEvidenceIn(db, observationId, now));
}

export function sourcedOfferEvidenceIn(db:Database.Database, observationId:string, now:number) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_organizations'").get()) return;
  const row = db.prepare<[string], {
    account:string; threadId:string; sender:string; text:string; subject:string; observedAt:number;
    organization:string; organizationId:string; source:string;
  }>(`SELECT i.account,i.threadId,i."from" sender,i.text,i.subject,i.receivedAt observedAt,
      org.organization,g.organizationId,org.sourceUrl source
    FROM sales_inbound i JOIN sales_leads l ON l.id=i.leadId
    JOIN demand_organizations g ON g.leadId=l.id JOIN sales_leads org ON org.id=g.organizationId
    WHERE i.id=? AND l.stage IN ('found','qualified') AND org.stage IN ('found','qualified')
      AND l.sourceUrl='mailto:'||i."from" AND length(trim(g.evidence))>0
      AND NOT EXISTS(SELECT 1 FROM sales_suppressed s WHERE s.email=i."from")
      AND NOT EXISTS(SELECT 1 FROM demand_parallel_leads a WHERE a.leadId=l.id)
      AND NOT EXISTS(SELECT 1 FROM sales_inbound other WHERE other.account=i.account
        AND other.threadId=i.threadId AND other.id<>i.id)
      AND NOT EXISTS(SELECT 1 FROM sales_inbound earlier
        JOIN demand_organizations eg ON eg.leadId=earlier.leadId
        WHERE eg.organizationId=g.organizationId AND lower(trim(earlier.subject))=lower(trim(i.subject))
        AND (earlier.receivedAt<i.receivedAt OR (earlier.receivedAt=i.receivedAt AND earlier.rowid<i.rowid)))
      AND NOT EXISTS(SELECT 1 FROM sales_replies r WHERE r.leadId=l.id AND r.receivedAt>=i.receivedAt)
      AND NOT EXISTS(SELECT 1 FROM demand_observations o WHERE o.leadId=l.id
        AND o.kind='loss' AND o.recordedAt>=i.receivedAt)`).get(observationId);
  if (row && (typeof row.text !== "string" || typeof row.subject !== "string" ||
      typeof row.sender !== "string" || !validText(row.organization))) throw Error("Unreadable Sales source.");
  if (!row || !validText(row.threadId) || !validText(row.account) || !Number.isSafeInteger(row.observedAt) ||
      row.observedAt <= 0 || row.observedAt > now || row.subject.trim().toLowerCase() !== "request for quote") return;
  let source:string;
  try { source = publicSource(row.source); } catch { return; }
  if (new URL(source).hostname.replace(/^www\./,"") !== row.sender.split("@")[1]) return;
  // Only recognize an explicit, unambiguous offer, AUD budget, original
  // reply channel and deadline. Any additional promised work needs review.
  const parts = row.text.trim().split(/\.\s+/);
  if (parts.length !== 3) return;
  const request = /^(?:please quote for|we need|i need) (.+)$/i.exec(parts[0]);
  const budget = /^(?:our )?budget(?: is|:)? (?:AUD\s*\$?|A\$)(\d{1,6})(?:\.(\d{2}))?$/i.exec(parts[1]);
  const reply = /^please reply(?: to this email)? by (\d{4}-\d{2}-\d{2})\.?$/i.exec(parts[2]);
  if (!request || !budget || !reply) return;
  const service = allServices.find(s => s.name.toLowerCase() === request[1].toLowerCase());
  if (!service || matchService(request[1],[service.id]) !== service.id) return;
  const deadline = Date.parse(reply[1]);
  if (!Number.isFinite(deadline) || new Date(deadline).toISOString().slice(0,10) !== reply[1]) return;
  const validUntil = Math.min(row.observedAt + 30*day, deadline + day);
  if (validUntil <= now) return;
  return {observationId, requestId:"inbox-"+digest(JSON.stringify([row.account,row.threadId])),
    observedAt:row.observedAt, validUntil, source, serviceId:service.id, organization:row.organization,
    organizationId:row.organizationId, priceMinor:Number(budget[1]+(budget[2] ?? "00")), responseRoute:"Original inbox thread",
    provenance:"sales-inbound" as const, commitmentAuthorized:false as const};
}
