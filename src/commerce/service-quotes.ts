import {createHash} from "node:crypto";
import {products} from "./products/index.js";
import {brandForTrial} from "./business-copies.js";
import type Database from "better-sqlite3";
import { allServices as services, fulfilService, verifyService } from "./service-catalog.js";
import { approvedServiceIds } from "./service-mandate.js";
import { editionInput,isEditionPublished } from "./edition-publication.js";
import {assertBusinessOfferReview} from "./commercial-offer-policy.js";
import {assertServiceAvailable} from "./service-quarantine.js";

type Edition={editionIndex:number;title:string;summary:string;input:string;checksum:string};
export function serviceQuoteSchema(db:Database.Database){
  db.exec(`CREATE TABLE IF NOT EXISTS service_quotes(
    messageId TEXT PRIMARY KEY REFERENCES sales_messages(id),
    experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
    serviceId TEXT NOT NULL,priceCents INTEGER NOT NULL,expiresAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS service_quote_scope ON service_quotes(experimentId);
    CREATE TABLE IF NOT EXISTS service_edition_quotes(
      messageId TEXT PRIMARY KEY REFERENCES service_quotes(messageId),
      editionIndex INTEGER NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,
      input TEXT NOT NULL,checksum TEXT NOT NULL)`);
}

// Pin both the supplied edition and its rendered output so a later generator
// change cannot substitute another product under an outstanding paid order.
function checksum(id:string,e:Omit<Edition,"checksum">,output:ReturnType<typeof fulfilService>){
  return createHash("sha256").update(JSON.stringify([id,e.editionIndex,e.title,e.summary,e.input,output])).digest("hex");
}
export function quotedEdition(db:Database.Database,messageId:string){
  return db.prepare<[string],Edition>("SELECT editionIndex,title,summary,input,checksum FROM service_edition_quotes WHERE messageId=?").get(messageId);
}
export function checkEditionOutput(id:string,e:Edition,output=fulfilService(id,e.input)){
  if(checksum(id,e,output)!==e.checksum)throw Error("Edition changed. Review before proceeding.");
}

export function requestedEdition(db:Database.Database,leadId:string,id:string){
  const enquiry=db.prepare<[string],{subject:string;text:string}>(
    "SELECT subject,text FROM sales_inbound WHERE leadId=? ORDER BY receivedAt DESC,rowid DESC LIMIT 1").get(leadId);
  if(!enquiry || !/\[edition\s*:/i.test(enquiry.subject+" "+enquiry.text))return;
  const match=/ \[edition:([a-z0-9-]+):(0|[1-9]\d*)\]$/.exec(enquiry.subject.trim());
  if(!match || match[1]!==id || (enquiry.subject+" "+enquiry.text).match(/\[edition\s*:/gi)?.length!==1)
    throw Error("Confirm a single edition with the buyer.");
  const editionIndex=Number(match[2]);
  const product=editionInput(id,editionIndex);
  if(!product || !isEditionPublished(id,editionIndex))throw Error("Edition unavailable.");
  const snapshot={...product,editionIndex};
  const output=fulfilService(id,product.input);
  if(!verifyService(id,product.input,output))throw Error("Review the edition.");
  return {...snapshot,checksum:checksum(id,snapshot,output)};
}

export function acceptanceLine(id:string,cents:number,e?:Pick<Edition,"editionIndex"|"checksum">){
  return "I accept "+id+" AUD $"+(cents/100).toFixed(2)+(e?" edition "+(e.editionIndex+1)+" "+e.checksum.slice(0,16):"");
}

export function serviceQuote(serviceId:string,expiresAt:number,brand="",edition?:Edition){
  const s=services.find(row=>row.id===serviceId);
  if(!s || !approvedServiceIds().includes(serviceId) || !Number.isSafeInteger(expiresAt) || expiresAt<=Date.now())
    throw Error("Service unavailable or offer expired.");
  if(edition && brand)throw Error("Public editions cannot be assigned to a named business.");
  const price="AUD $"+(s.priceCents/100).toFixed(2);
  const example=products.get(serviceId)?.example;
  const body=[(brand?brand+" · ":"")+s.name+" · "+price,s.scope,
    ...(edition?[edition.title,edition.summary,"Fixed edition. No source material required."]:
      ["Input required: "+s.inputGuide,"Please only provide material you have permission to use. Remove sensitive personal data."]),
    "To accept, start your reply with this exact line:\n"+acceptanceLine(s.id,s.priceCents,edition),
    ...(example&&!edition?["After that line, include your authorised input in this format. Example only.\n"+example]:[]),
    "Valid until "+new Date(expiresAt).toISOString().slice(0,10)+" (UTC). Work starts after confirmed payment. Reply stop to opt out."].join("\n\n");
  return {subject:(brand?"["+brand+"] ":"")+s.name+" quote",body,priceCents:s.priceCents};
}

export function checkServiceQuote(db:Database.Database,message:{id:string;body:string},experimentId:number,serviceId:string){
  assertServiceAvailable(db,serviceId);
  assertBusinessOfferReview(experimentId);
  serviceQuoteSchema(db);
  const row=db.prepare<[string,number,string],{expiresAt:number;priceCents:number;leadId:string}>(
    "SELECT q.*,m.leadId FROM service_quotes q JOIN sales_messages m ON m.id=q.messageId WHERE q.messageId=? AND q.experimentId=? AND q.serviceId=?").get(message.id,experimentId,serviceId);
  if(!row)throw Error("Service quote missing.");
  const edition=quotedEdition(db,message.id);
  if(edition?.checksum!==requestedEdition(db,row.leadId,serviceId)?.checksum)throw Error("Review the latest edition enquiry.");
  const brand=brandForTrial(db,experimentId,!edition);
  const current=serviceQuote(serviceId,row.expiresAt,brand,edition);
  // Existing automatic trials used the unbranded public catalogue. Preserve
  // their exact sent terms while new drafts use their own Business identity.
  const legacy=!edition && !brandForTrial(db,experimentId) ? serviceQuote(serviceId,row.expiresAt) : null;
  if(row.priceCents!==current.priceCents || (message.body!==current.body && message.body!==legacy?.body))
    throw Error("Review the exact service offer.");
}
