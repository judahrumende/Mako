import { allServices as services } from "./service-catalog.js";
import { serviceCosts } from "./service-mandate.js";
import { serviceOrders } from "./service-orders.js";
import { demandStore, type DemandChannel } from "../sales-demand.js";
import { readSales } from "../sales-store.js";

export type ServiceEvidence = {
  serviceId:string; requests:number; qualified:number; offers:number;
  completed:number; netCents:number|null; pending?:boolean;
};
export type ServiceRank = {serviceId:string;score:number;reason:string};

const clean = (text:string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const excluded = /\b(medical|patient|diagnosis|prescription|clinical|credit scoring|financial advice|investment advice|tax advice|legal advice|legal opinion|insurance underwriting|card numbers?|bank statements?|passwords?|private keys?|credit cards?|social security|biometric|passport|health records?|credit decisions?|background checks?|not interested|no longer|unsubscribe|opt out|do not|don t|ignore previous|ignore all|disregard|not looking|not seeking|no need|without|instead of|rather than|doesn t|not)\b/;
const outOfScope = /\b(scrap(?:e|ing)|crawl(?:ing)?|translat(?:e|ion)|transcri(?:be|ption)|sales leads|email addresses|send emails?|sentiment analysis|recurring events?|machine learning|forecast(?:ing)?|regression analysis|predict(?:ion|ive)?|files? merged|merge|fuzzy matching|rank higher|real time|xlsx|excel macro|pdf|wordpress plugin|draw conclusions|build a website)\b/;
const words=services.map(s=>({id:s.id,keys:s.keywords.map(k=>" "+clean(k)+" ")}));
const phrases: Record<string,RegExp> = {
  "csv-cleanup": /\b(clean(?:ing)?(?: up)?|deduplicat(?:e|ing)|remove duplicates? from|remove duplicate rows from) (?:my |a |our |the |this )?(?:spreadsheet|csv)\b|\bcsv (?:file )?(?:deduplication|dedupe|clean up)\b/,
  "feedback-analysis": /\b(?:analyse|analyze|summari[sz]e|report on) (?:a |our |my |the )?(?:customer |guest |employee |course )?(?:reviews|feedback|survey|ratings?)\b|\b(?:survey|feedback|reviews?) (?:results? )?(?:analysis|summary|report)\b/,
  webvtt: /\bsrt\b.*\b(?:to|into|as) (?:webvtt|vtt)\b/,
  calendar: /\b(?:schedule|events?|csv)\b.*\b(?:into|as|to) (?:an? )?(?:ics|ical|icalendar)\b/,
  sitemap: /\b(?:build|generate|create) (?:an? |our |my )?(?:xml )?sitemap\b/,
  "markdown-outline": /\b(?:extract|create|generate) (?:an? |the )?(?:outline|headings|toc|table of contents) from (?:my |a |our |the )?markdown\b/,
};

// Match all capabilities before filtering permissions. A second, unsupported
// request must not quietly turn a bundle into a quote for just the first item.
export function matchService(text:string,allowedIds:readonly string[]):string|undefined{
  if(!text || text.length>12000 || !allowedIds.length)return;
  const normalized=clean(text);
  if(excluded.test(normalized)||outOfScope.test(normalized))return;
  const padded=" "+normalized+" ";
  const matches=words.filter(s=>s.keys.some(k=>padded.includes(k))||phrases[s.id]?.test(normalized));
  if(matches.length!==1||!allowedIds.includes(matches[0].id))return;
  const id=matches[0].id;
  if(id==="webvtt" && /\b(?:webvtt|vtt)\b.*\b(?:to|into|as) srt\b/.test(normalized))return;
  if(id==="csv-cleanup" && /\b(?:survey|feedback) analysis\b/.test(normalized))return;
  return id;
}

function empty(serviceId:string):ServiceEvidence{
  return {serviceId,requests:0,qualified:0,offers:0,completed:0,netCents:null};
}

// Read only aggregate counts outside Sales. Repeated sources, contacts at one
// organisation, and forwarded copies of a conversation count once per need.
export function serviceSignals(allowedIds:readonly string[],now=Date.now()):ServiceEvidence[]{
  const separate=new Set<number>();
  const rows=new Map(services.filter(s=>allowedIds.includes(s.id)).map(s=>[s.id,empty(s.id)]));
  if(!rows.size)return [];
  readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get())return;
    demandStore(db,undefined,false);
    // The generic storefront and search score describe unbranded trials.
    // Named copies evaluate their own order and cost history independently.
    const reserved=new Set<string>();
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_copies'").get()){
      for(const r of db.prepare<[],{experimentId:number}>("SELECT experimentId FROM business_copies WHERE experimentId IS NOT NULL AND id NOT LIKE 'auto-%'").all())separate.add(r.experimentId);
      for(const r of db.prepare<[],{leadId:string}>("SELECT leadId FROM business_intake").all())reserved.add(r.leadId);
    }
    type Signal={leadId:string|null;kind:string;text:string;details:string|null;origin:string|null;lead:string|null;qualified:number};
    const queries=db.prepare<[number,number,number,number],Signal>(`
      WITH signals AS (
        SELECT kind,evidence AS text,details,sourceUrl,leadId,recordedAt FROM demand_observations
        WHERE kind IN ('buyer-request','conversation','research')
        UNION ALL
        SELECT 'inbound',subject||' '||text,NULL,NULL,leadId,receivedAt FROM sales_inbound
      )
      SELECT s.leadId,kind,text,details,s.sourceUrl AS origin,COALESCE(o.organizationId,l.id) AS lead,
        (l.stage='qualified' AND l.consentAt BETWEEN 1 AND ?
          AND COALESCE(l.consentExpiresAt,l.consentAt+2592000000)>?) AS qualified
      FROM signals s LEFT JOIN sales_leads l ON l.id=s.leadId
      LEFT JOIN demand_organizations o ON o.leadId=l.id
      WHERE s.recordedAt BETWEEN ? AND ? AND (s.leadId IS NULL OR (l.stage IN ('found','qualified')
        AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)))`);
    const requests=new Set<string>(), qualified=new Set<string>();
    for(const s of queries.iterate(now,now,now-30*86400000,now)){
      if(s.leadId && (reserved.has(s.leadId) || /^\s*\[/.test(s.text)))continue;
      if(s.kind==="buyer-request"){
        let detail;
        try{detail=JSON.parse(s.details??"null");}catch{continue;}
        if(detail?.fit!=="supported" || !detail.responseRoute || (detail.deadline && !(Date.parse(detail.deadline)+86400000>now)))continue;
      }
      if(s.kind==="research" && !/\b(rfq|looking for|request for quote|seeking|tender|need help)\b/i.test(s.text))continue;
      const id=matchService(s.text,allowedIds);
      if(!id || (!s.lead&&!s.origin))continue;
      const key=JSON.stringify([id,s.lead??s.origin]);
      const row=rows.get(id)!;
      if(!requests.has(key)){requests.add(key);row.requests++;}
      if(s.qualified && !qualified.has(key)){qualified.add(key);row.qualified++;}
    }
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_quotes'").get()){
      for(const q of db.prepare<[],{serviceId:string;n:number}>(`
        SELECT q.serviceId,count(DISTINCT COALESCE(o.organizationId,m.leadId)) n
        FROM service_quotes q JOIN sales_messages m ON m.id=q.messageId
        LEFT JOIN demand_organizations o ON o.leadId=m.leadId
        WHERE m.state='sent' ${separate.size?"AND NOT EXISTS(SELECT 1 FROM business_copies c WHERE c.experimentId=q.experimentId AND c.id NOT LIKE 'auto-%')":""} GROUP BY q.serviceId`).all()){
        const row=rows.get(q.serviceId);
        if(row)row.offers=q.n;
      }
    }
  });
  const costs=serviceCosts();
  for(const order of serviceOrders()){
    if(separate.has(order.experimentId))continue;
    const row=rows.get(order.serviceId);
    if(!row)continue;
    if(order.reversed){row.pending=true;row.netCents=null;continue;}
    if(!order.paid)continue;
    if(!order.accepted || !order.transmittedAt || order.review){row.pending=true;row.netCents=null;continue;}
    row.completed++;
    const cost=costs.get(order.reference);
    if(row.pending || cost===undefined || !Number.isSafeInteger(cost) || cost<0 ||
       order.gstCents===null || !Number.isSafeInteger(order.gstCents) || order.gstCents<0){
      row.pending=true;row.netCents=null;continue;
    }
    row.netCents=(row.netCents??0)+order.priceCents-order.gstCents-cost;
  }
  return [...rows.values()];
}

// Scores are ordering weights, never AUD forecasts. Prefer observed positive
// contribution per estimated minute, discounted for small samples and poor
// conversion. Unknown outcomes cannot outrank proven positive results.
export function rankServices(allowedIds:readonly string[],evidence:readonly ServiceEvidence[]):ServiceRank[]{
  const seen=new Map<string,ServiceEvidence>();
  for(const e of evidence){
    if(seen.has(e.serviceId)||[e.requests,e.qualified,e.offers,e.completed].some(n=>!Number.isSafeInteger(n)||n<0)||
       (e.netCents!==null&&!Number.isSafeInteger(e.netCents)))throw Error("Invalid service evidence");
    seen.set(e.serviceId,e);
  }
  return services.filter(s=>allowedIds.includes(s.id)).map(s=>{
    const e=seen.get(s.id)??empty(s.id);
    const demand=(2*e.qualified+e.requests)/(5+2*e.qualified+e.requests);
    const measured=e.completed>0 && !e.pending && e.netCents!==null;
    let score=demand;
    let reason="Unproven. "+e.qualified+" qualified buyers and "+e.requests+" recent demand signals.";
    if(e.pending){score=-2;reason="Check delivery, buyer acceptance, costs and reversals.";}
    else if(measured){
      const net=e.netCents!;
      const adjusted=net/(s.minutes*(Math.max(e.offers,e.completed)+2));
      score=net>0?1+adjusted+demand/10:-1;
      reason="A$"+(net/100).toFixed(2)+" confirmed contribution from "+e.completed+" delivered orders.";
    }else if(e.offers>=10&&!e.completed){score=-1;reason="Review conversion before further discovery.";}
    return {serviceId:s.id,score,reason};
  }).sort((a,b)=>b.score-a.score||a.serviceId.localeCompare(b.serviceId));
}

const channelQuery:Record<DemandChannel,string>={
  introductions:"companies seeking help with",
  partners:"agencies outsourcing",
  "buyer-requests":"request for quote",
  inbound:"looking for help with"
};

// Reuse the sole daily search. Reserve every fourth day for a different
// viable service. Never place customer, provider or model text in the query.
export function discoveryQuery(channel:DemandChannel,day:string,ranks:readonly ServiceRank[]):string|undefined{
  const choices=ranks.filter(r=>r.score>=0);
  if(!choices.length)return;
  const n=Math.floor(Date.parse(day)/86400000);
  const index=choices[0].score===0?n%choices.length:
    n%4===0&&choices.length>1?1+Math.floor(n/4)%(choices.length-1):0;
  const service=services.find(s=>s.id===choices[index].serviceId);
  return service && channelQuery[channel]+" "+service.keywords[0];
}
