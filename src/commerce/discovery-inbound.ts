import {conversationRestriction} from "./buying-request-restrictions.js";
import {allServices} from "./service-catalog.js";
import {copy,translated,type Language} from "./offer-translations.js";
// Read only authenticated, original inbox records. A source observation never
// grants permission to introduce, market, or send a reply.
import { createHash } from "node:crypto";
import { readSales } from "../sales-store.js";
import { operationStore } from "./commercial-mandate.js";
import { sellerFor, copyFor, sellersFor, copiesFor } from "./introduction-seller.js";
import { communicationMandate } from "./communication-mandate.js";
import { approvedServiceIds, serviceDecision } from "./service-mandate.js";
import { matchService } from "./service-discovery.js";
import type { ProspectEvidence } from "./prospect-qualification.js";
import type { DiscoverySource } from "./discovery-scheduler.js";

type InboundRow={seq:number;id:string;account:string;threadId:string;from:string;subject:string;text:string;receivedAt:number};
const day=86400000;
const has=(db:import("better-sqlite3").Database,name:string)=>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const digest=(account:string,thread:string)=>createHash("sha256").update(JSON.stringify([account,thread])).digest("hex");
const clean=(s:string)=>s.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,1000);
function binding(businessId:string,now:number){
  const seller=sellerFor(businessId);
  if(!seller?.enabled || !approvedServiceIds().includes(seller.offerId))return;
  const copy=copyFor(seller.copyId);
  const scope=communicationMandate().scopes.find(s=>s.businessId===businessId && s.seller===seller.seller);
  if(!copy || copy.account!==seller.seller || copy.template!==seller.offerId || !allowsInboundScope(scope,seller.offerId,now))return;
  return {seller,copy,scope};
}
// Mailbox ownership and an exact offer enquiry determine the route. Source hints
// are editable, so they are stripped before checking the message.
function uniqueMailbox(businessId:string,account:string,offerId:string){
  return operationStore(false,db=>{
    const owners=db.prepare<[string,string],{businessId:string}>(`
      SELECT DISTINCT businessId FROM introduction_sellers WHERE json_extract(body,'$.seller')=?
        AND json_extract(body,'$.offerId')=? AND json_extract(body,'$.enabled')=1 LIMIT 2`).all(account,offerId);
    return owners.length===1 && owners[0].businessId===businessId;
  });
}
function buyerPage(r:InboundRow,offerId:string){
  const service=allServices.find(s=>s.id===offerId);
  if(!service || r.subject!==service.name+" enquiry")return;
  const lines=r.text.trim().split(/\r?\n/);
  const marker=/^\[source:buyer-(page|share):(en|es|pt|fr):([a-z0-9-]+)\]$/.exec(lines.at(-1)??"");
  if(marker)lines.pop();
  const body=lines.join("\n").trim();
  for(const lang of Object.keys(copy) as Language[]){
    const request=copy[lang].mail+" "+(lang==="en"?service.keywords[0]:translated(service,lang).name+" ("+service.keywords[0]+")");
    if(body!==request+". "+copy[lang].consent)continue;
    return marker && marker[2]===lang && marker[3]===offerId?"buyer "+marker[1]+" ("+lang+", unverified attribution)":"buyer enquiry";
  }
}
function rows(businessId:string,now:number,observation?:ProspectEvidence):InboundRow[]{
  const b=binding(businessId,now);
  if(!b || (observation && b.seller.offerId!==observation.offerId))return [];
  return readSales(db=>{
    if(!has(db,"communication_inbound") || !has(db,"sales_suppressed"))return [];
    // Only the first message of an unambiguous original thread can establish
    // discovery. Replies remain on the existing scoped conversation.
    // A qualification read checks one original message, never the full inbox.
    if(observation)db.function("finder_inbound_source",(account:string,thread:string)=>"inbound:"+digest(account,thread));
    const all=db.prepare<[{account:string;identity?:string;observedAt?:number;source?:string}],InboundRow>(`
      SELECT i.rowid seq,i.* FROM communication_inbound i WHERE i.account=@account
      ${observation?`AND i.receivedAt=@observedAt AND i."from"=@identity
        AND finder_inbound_source(i.account,i.threadId)=@source`:""}
      AND NOT EXISTS(SELECT 1 FROM communication_inbound p WHERE p.account=i.account
        AND p.threadId=i.threadId AND (p.receivedAt<i.receivedAt OR
          (p.receivedAt=i.receivedAt AND p.rowid<i.rowid)))
      AND NOT EXISTS(SELECT 1 FROM communication_inbound p WHERE p.account=i.account
        AND p.threadId=i.threadId AND p."from"!=i."from")
      AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE lower(x.email)=lower(i."from"))
      AND i.receivedAt BETWEEN ${now-30*day} AND ${now}
      ORDER BY i.rowid ${observation?"LIMIT 1":""}`).all({account:b.seller.seller,...(observation?
        {observedAt:observation.observedAt,identity:observation.identity,source:observation.source}:{})});
    const brand=b.copy.brand.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
    let unique:boolean|undefined;
    return all.filter(r=>{
      const name=/^\s*\[([^\]]+)\]/.exec(r.subject)?.[1]?.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
      if(r.from===b.seller.seller || r.from.length>160 ||
        /forwarded message|begin forwarded message|^\s*(?:fw|fwd):/im.test(r.subject+"\n"+r.text))return false;
      if(!name && buyerPage(r,b.seller.offerId))return unique??=uniqueMailbox(businessId,b.seller.seller,b.seller.offerId);
      return name===brand &&
        /\b(?:need|looking for|can you|could you|please|price|cost|quote|help|sample|inputs?|files?)\b/i.test(r.text) &&
        matchService(r.subject+" "+r.text,[b.seller.offerId])===b.seller.offerId;
    });
  })??[];
}
export function inboundDisposition(businessId:string,source:string,now=Date.now(),observation?:ProspectEvidence){
  if(!/^inbound:[a-f0-9]{64}$/.test(source))return;
  const current=rows(businessId,now,observation).find(r=>"inbound:"+digest(r.account,r.threadId)===source);
  if(!current)return {disposition:"withdrawn"};
  const restriction=readSales(db=>conversationRestriction(db,current.account,current.threadId,current.from));
  return {disposition:"eligible",...(restriction?{contact:restriction.contact}:{})};
}
function inboundScope(businessId:string,seller:NonNullable<ReturnType<typeof sellerFor>>,
  scope:ReturnType<typeof communicationMandate>["scopes"][number]){
  return {key:JSON.stringify(["inbound",businessId,seller.copyId,seller.revision,scope.revision]),
    permission:"Original authenticated Business inbox enquiries, for scoped response research only",
    dailyPages:100,dailyCostCents:0,pageCostCents:0,intervalMs:1000};
}
type CommunicationRevision=ReturnType<typeof communicationMandate>["scopes"][number];
function allowsInboundScope(scope:CommunicationRevision|undefined,offerId:string,now:number):scope is CommunicationRevision{
  return !!scope?.enabled && scope.scope.offerId===offerId && scope.scope.expiresAt>now &&
    scope.scope.classes.some(c=>["reply","sample","follow-up"].includes(c));
}
function inboundInventoryBatch(businessIds:readonly string[],now:number){
  const result=new Map<string,ReturnType<typeof inboundScope>>();
  const sellers=sellersFor(businessIds);
  if(!sellers.size)return result;
  const approved=new Set(approvedServiceIds());
  const copies=copiesFor([...sellers.values()].map(s=>s.copyId));
  const scopes=communicationMandate().scopes;
  const bySeller=new Map(scopes.map(s=>[JSON.stringify([s.businessId,s.seller]),s]));
  for(const [id,seller] of sellers){
    if(!seller.enabled || !approved.has(seller.offerId))continue;
    const copy=copies.get(seller.copyId),scope=bySeller.get(JSON.stringify([id,seller.seller]));
    if(!copy || copy.account!==seller.seller || copy.template!==seller.offerId ||
      !allowsInboundScope(scope,seller.offerId,now))continue;
    result.set(id,inboundScope(id,seller,scope));
  }
  return result;
}
export const inboundSource:DiscoverySource={
  id:"recorded-inbound",kind:"inbound",
  candidates:()=>operationStore(false,db=>{
    if(!has(db,"introduction_sellers"))return [];
    return db.prepare<[],{businessId:string}>("SELECT DISTINCT businessId FROM introduction_sellers").all().map(r=>r.businessId);
  }),
  withdrawnCandidates(businessIds,now){
    const sellers=sellersFor(businessIds);
    const mandate=serviceDecision();
    const confirmedDecision=mandate.recognized;
    const scopes=new Map(communicationMandate().scopes.map(s=>[JSON.stringify([s.businessId,s.seller]),s]));
    const result=new Set<string>();
    for(const [id,seller] of sellers){
      const scope=scopes.get(JSON.stringify([id,seller.seller]));
      if(!seller.enabled || (confirmedDecision && !mandate.ids.includes(seller.offerId)) ||
        (scope && !allowsInboundScope(scope,seller.offerId,now)))result.add(id);
    }
    return result;
  },
  inventoryBatch:inboundInventoryBatch,
  inventory(businessId,now){
    const b=binding(businessId,now);
    if(!b)return;
    return inboundScope(businessId,b.seller,b.scope);
  },
  remaining(businessId,cursor,now){return rows(businessId,now).filter(r=>r.seq>Number(cursor??0)).length;},
  async read({businessId,scope,cursor,signal}){
    signal.throwIfAborted();
    if(inboundSource.inventory(businessId,Date.now())?.key!==scope.key || (cursor!==null && !/^\d+$/.test(cursor)))
      throw Error("Inbox authority changed.");
    const b=binding(businessId,Date.now())!;
    const remaining=rows(businessId,Date.now()).filter(r=>r.seq>Number(cursor??0));
    const page=remaining.slice(0,100);
    return {nextCursor:remaining.length>100?String(page[page.length-1].seq):null,costCents:0,
      prospects:readSales(db=>page.map(r=>({
        identity:r.from,source:"inbound:"+digest(r.account,r.threadId),observedAt:r.receivedAt,
        costCents:0,sourceKind:"inbound" as const,offerId:b.seller.offerId,fitEvidence:"supported" as const,
        fit:clean("Original enquiry for "+b.seller.offerId+" · "+(buyerPage(r,b.seller.offerId)??r.subject)),
        need:clean(r.text),permission:clean("Original inbox "+r.account+" · thread "+r.threadId+" · message "+r.id+
          " · requested response only, no marketing"),
        contact:conversationRestriction(db,r.account,r.threadId,r.from)?.contact??"unknown" as const
      })))??[]};
  }
};
