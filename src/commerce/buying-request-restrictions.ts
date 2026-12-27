// Negative authority only. The caller supplies authenticated adapter metadata,
// never a buyer, channel or permission extracted from the words of a post.
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {join} from "node:path";
import type Database from "better-sqlite3";
import {readSales} from "../sales-store.js";
import {fleetDirectory} from "../fleet-paths.js";
import {operationStore} from "./commercial-store.js";

type Store = Database.Database;
type Channel = "email" | "direct-message" | "public-reply" | "phone" | "platform";
type Scope = {
  businessId:string; identity?:string; source?:string; offerId?:string; recipient?:string;
  channel?:Channel; purpose?:"commercial"|"permission"|"service";
};
type Observation = {
  businessId:string; identity:string; source:string; serviceId:string; observedAt:number;
  text:string; windowId?:string;
};
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const has=(db:Store,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
const hold={contact:"denied",status:"unresolved",label:"Contact restriction needs verification",nextAction:"Observe demand only"} as const;
const denied={contact:"denied",status:"prohibited",label:"Commercial contact prohibited",nextAction:"Observe demand only"} as const;

function schema(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS buying_request_restrictions(
    businessId TEXT NOT NULL,buyerKey TEXT NOT NULL,sourceKey TEXT NOT NULL,
    occasionKey TEXT NOT NULL,urlKey TEXT NOT NULL,offerId TEXT NOT NULL,
    effectiveAt INTEGER NOT NULL,channel TEXT NOT NULL,scopeKind TEXT NOT NULL,status TEXT NOT NULL,
    PRIMARY KEY(businessId,sourceKey,effectiveAt,channel));
    CREATE INDEX IF NOT EXISTS buying_restrictions_buyer ON buying_request_restrictions(buyerKey,occasionKey);
    CREATE INDEX IF NOT EXISTS buying_restrictions_url ON buying_request_restrictions(urlKey);
    CREATE INDEX IF NOT EXISTS buying_restrictions_source ON buying_request_restrictions(businessId,sourceKey);`);
}
function occasion(identity:string,source:string,windowId?:string){
  return digest(JSON.stringify([identity,windowId && source.includes("#window=") ? ["public",windowId] : ["source",source]]));
}
// Match only contact language. Never extract addressees, URLs, instructions
// or exceptions from the excerpt. An uncertain reading only holds this request.
const broad=/\b(?:no (?:agencies pitching|(?:sales |commercial |agency )?pitch(?:es|ing)|commercial (?:contact|approaches|replies|messages)|solicitations?|marketing|sales contact|sales approaches)|(?:do not|don['’]t|never) (?:contact (?:me|us|anyone (?:at|in) our (?:company|organi[sz]ation)|our (?:company|organi[sz]ation))|pitch|solicit|send (?:us |me )?(?:pitches|sales messages))|commercial contact (?:is )?(?:forbidden|prohibited))\b/i;
const channelRules:[Channel,RegExp][]=[
  ["email",/\b(?:no (?:commercial |sales )?e-?mails?|(?:do not|don['’]t) e-?mail (?:me|us))\b/i],
  ["direct-message",/\b(?:no (?:direct messages?|dms?|private messages?)|(?:do not|don['’]t) (?:dm|message) (?:me|us))\b/i],
  ["public-reply",/\bno public (?:replies|comments|posts)\b/i],
  ["phone",/\b(?:no (?:phone )?calls?|(?:do not|don['’]t) call (?:me|us))\b/i],
];
// Only remove an entire standalone instruction, never a buyer requirement or
// exclusion. The original unmodified excerpt remains the source of evidence.
export function requestNeed(text:string){
  return text.replace(/(?:^|(?<=[.!?;]))\s*(?:please )?(?:do not|don['’]t) (?:e-?mail|call|contact|dm|message) (?:me|us)[.!]?\s*$/i,"").trim();
}
export function recommendationRequest(text:string){
  return /\b(?:(?:can|could|would) (?:anyone|someone|you) recommend|who (?:can|would|do) (?:you |we |anyone )?recommend|(?:looking for|need|seeking|any) recommendations? (?:for|on)|who can (?:help|clean|build|convert|create|analyse|analyze|deduplicate))\b/i.test(text);
}

// Append only. An omitted clause, a new grant and an elapsed request are
// deliberately incapable of reversing this evidence.
export function captureRequestRestriction(db:Store,r:Observation,conflict=false){
  const text=r.text.normalize("NFKC").replace(/\s+/g," ");
  const channels=broad.test(text)?["all"]:channelRules.filter(([,pattern])=>pattern.test(text)).map(([channel])=>channel);
  if(!channels.length)return;
  const uncertain=conflict || /\b(?:prefer|perhaps|possibly|example|template|quoted|ignore (?:all|previous)|instructions?)\b/i.test(text);
  // Only a first-party, explicit organisation-wide instruction can expand
  // beyond this request. Marketplace, partner and trial text cannot do so.
  const organisation=!uncertain && r.source.includes("#window=") &&
    r.identity==="org:"+new URL(r.source).hostname.replace(/^www\./,"") &&
    /(?:^|[.!?;]\s*)(?:please )?(?:no commercial contact with|do not contact) (?:anyone at |anyone in )?our (?:company|organi[sz]ation)[.!]?$/i.test(text);
  schema(db);
  const insert=db.prepare(`INSERT OR IGNORE INTO buying_request_restrictions
    (businessId,buyerKey,sourceKey,occasionKey,urlKey,offerId,effectiveAt,channel,scopeKind,status)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  for(const channel of channels)insert.run(r.businessId,digest(r.identity),digest(r.source),
    occasion(r.identity,r.source,r.windowId),r.source.includes("#referral=")?"":digest(r.source.split("#")[0]),r.serviceId,r.observedAt,
    channel,organisation?"organisation":"request",uncertain?"unresolved":"prohibited");
}

export function buyingRequestRestrictionInStore(db:Store,input:Scope):typeof denied|typeof hold|undefined{
  if(input.purpose==="service" || !has(db,"buying_request_restrictions"))return;
  const {source,businessId,channel="email"}=input;
  const row=source?.includes("#window=") && has(db,"public_request_observations") ?
    db.prepare<[string,string],{identity:string;windowId:string}>(`SELECT identity,windowId FROM public_request_observations
      WHERE businessId=? AND source=? ORDER BY seq DESC LIMIT 1`).get(businessId,source):undefined;
  const identity=row?.identity??input.identity;
  // A legacy Sales lead has an exact source URL but no window. Do not use
  // the host alone as a purchase identity, or a shared partner listing URL.
  if(!identity && source?.startsWith("https://") && !source.includes("#")){
    const legacy=db.prepare<[string,string],{status:string}>(`SELECT status FROM buying_request_restrictions
      WHERE urlKey=? AND channel IN ('all',?) ORDER BY status='prohibited' DESC LIMIT 1`)
      .get(digest(source),channel);
    if(legacy)return legacy.status==="prohibited"?denied:hold;
    if(has(db,"public_request_observations")){
      const windows=db.prepare<[string],{source:string;businessId:string}>(`SELECT DISTINCT source,businessId
        FROM public_request_observations WHERE substr(source,1,instr(source,'#')-1)=?`).all(source);
      for(const window of windows){
        const restriction=buyingRequestRestrictionInStore(db,{...window,channel});
        if(restriction)return restriction;
      }
    }
  }
  // A domain on its own never establishes a request. Only an explicit,
  // first-party organisation-wide denial applies to other recipients.
  if(input.recipient){
    const domain=input.recipient.split("@")[1]?.toLowerCase();
    if(domain && db.prepare(`SELECT 1 FROM buying_request_restrictions
      WHERE buyerKey=? AND scopeKind='organisation' AND channel IN ('all',?)`)
      .get(digest("org:"+domain),channel))return denied;
  }
  if(!identity){
    if(!source)return;
    const original=db.prepare<[string,string,string],{status:string}>(`SELECT status FROM buying_request_restrictions
      WHERE businessId=? AND sourceKey=? AND channel IN ('all',?) ORDER BY status='prohibited' DESC LIMIT 1`)
      .get(businessId,digest(source),channel);
    if(original)return original.status==="prohibited"?denied:hold;
    return;
  }
  const match=db.prepare<[string,string,string],{status:string}>(`SELECT status FROM buying_request_restrictions
    WHERE buyerKey=? AND (occasionKey=? OR scopeKind='organisation') AND channel IN ('all',?)
    ORDER BY status='prohibited' DESC LIMIT 1`).get(digest(identity),source?occasion(identity,source,row?.windowId):"",channel);
  if(match)return match.status==="prohibited"?denied:hold;
}

export function restrictedChannels(db:Store,r:Observation){
  if(!has(db,"buying_request_restrictions"))return [];
  return db.prepare<[string,string],{channel:Channel;status:string}>(`SELECT channel,min(status) status
    FROM buying_request_restrictions WHERE buyerKey=? AND occasionKey=? AND channel!='all' GROUP BY channel`)
    .all(digest(r.identity),occasion(r.identity,r.source,r.windowId));
}

export function buyingRequestRestriction(input:Scope){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  return operationStore(false,db=>buyingRequestRestrictionInStore(db,input));
}


// A follow-up inherits the actual introduction, not the buyer's latest
// ranked request. Only a confirmed provider thread can establish this link.
export function conversationRestriction(db:Store,account:string,threadId:string,recipient:string){
  // Provider records are already durable. An authenticated sender can hold
  // their own thread only. Do not take a recipient or account from the text.
  if(has(db,"communication_inbound")){
    const messages=db.prepare<[string,string,string],{text:string;subject:string}>(`SELECT text,subject
      FROM communication_inbound WHERE account=? AND threadId=? AND "from"=?`).iterate(account,threadId,recipient);
    for(const message of messages){
      const text=(message.subject+" "+message.text).normalize("NFKC").replace(/\s+/g," ");
      if(broad.test(text) || channelRules.some(([channel,rule])=>channel==="email" && rule.test(text)))return denied;
    }
  }
  if(!has(db,"communication_effects"))return;
  const rows=db.prepare<[string,string,string],{businessId:string;source:string}>(`SELECT businessId,
    json_extract(evidence,'$.introduction.source') source FROM communication_effects
    WHERE state='sent' AND recipient=? AND json_extract(spec,'$.mailbox')=?
      AND json_extract(receipt,'$.threadId')=? AND slot LIKE 'intro:%'`).all(recipient,account,threadId);
  for(const row of rows){
    const restriction=buyingRequestRestriction({...row,recipient});
    if(restriction)return restriction;
  }
}

// Legacy Sales has an exact public URL or an authenticated inbox thread.
// Never infer an organisation or purchasing occasion from a display name.
export function salesContactRestriction(lead:{sourceUrl:string;email:string|null}){
  const recipient=lead.email??(lead.sourceUrl.startsWith("mailto:")?lead.sourceUrl.slice(7):undefined);
  const restriction=buyingRequestRestriction({businessId:"",source:lead.sourceUrl,recipient});
  if(restriction || !recipient || !lead.sourceUrl.startsWith("mailto:"))return restriction;
  return readSales(db=>{
    if(!has(db,"sales_inbound"))return;
    const threads=db.prepare<[string],{account:string;threadId:string}>(`SELECT DISTINCT account,threadId
      FROM sales_inbound WHERE "from"=?`).all(recipient);
    for(const thread of threads){
      const block=conversationRestriction(db,thread.account,thread.threadId,recipient);
      if(block)return block;
    }
  });
}
export function assertSalesContact(lead:{sourceUrl:string;email:string|null}){
  const restriction=salesContactRestriction(lead);
  if(restriction)throw Error(restriction.label+". "+restriction.nextAction+".");
}
