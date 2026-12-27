import type Database from "better-sqlite3";
import type { ProspectEvidence } from "./prospect-qualification.js";
import { hasSqliteTable } from "./sqlite-table.js";
import { serviceDecision } from "./service-mandate.js";
import { channelDisposition } from "./channel-discovery.js";
import { globalDisposition } from "./global-source.js";
import { recordedRequestCurrent } from "./discovery-recorded-requests.js";
import { inboundDisposition } from "./discovery-inbound.js";
import { publicSignalState } from "./discovery-source-signals.js";

type Store=Database.Database;
type SourceFact={
  identity:string; observedAt:number; disposition:string; serviceId?:string;
  deadline?:number; permission?:string; interrupted?:number;
  signal?:Parameters<typeof publicSignalState>[0];
};

// Only the selected adapter is consulted. Each lookup uses that adapter's
// (Business, record key, revision) index, including on legacy stores. Match the
// full reference as well as the key before attributing a row to this handoff.
function sourceFactsSql(db:Store){
  const adapters=[
    ["window","public_request_observations","requestKey","seq",
      "'serviceId',o.serviceId,'deadline',o.deadline,'permission',o.permission"],
    ["marketplace","marketplace_observations","recordKey","seq",
      "'serviceId',o.serviceId,'deadline',o.deadline,'permission',o.permission || ' · ' || o.response"],
    ["directory","directory_observations","recordKey","seq",
      "'permission',o.permission || ' · ' || o.attribution"],
    ["tender","tender_observations","noticeKey","revision",
      "'serviceId',o.serviceId,'deadline',o.deadline,'permission',o.permission || ' · ' || o.attribution"],
    ["signal","public_signal_observations","signalKey","observedAt",
      `'serviceId',o.serviceId,'permission',o.permission || ' · ' || o.attribution,
       'signal',json_object('observedAt',o.observedAt,'status',o.status,'text',o.text,
         'problemEvidence',o.problemEvidence,'organization',o.organization,'serviceId',o.serviceId)`],
    ["referral","referral_observations","recordKey","seq","'serviceId',o.purpose"]
  ] as const;
  const cases=adapters.flatMap(([kind,table,key,revision,fields])=>{
    if(!hasSqliteTable(db,table) || (kind==="referral" && !hasSqliteTable(db,"referral_grants")))return [];
    const grant=kind==="referral" ? `LEFT JOIN referral_grants g ON g.businessId=o.businessId
      AND g.partnerId=o.partnerId AND g.purpose=o.purpose` : "";
    const status=kind==="referral" ? `CASE WHEN g.enabled=1 AND g.revision=o.revision
      THEN o.disposition ELSE 'withdrawn' END` : "o.disposition";
    // Public and marketplace corrections take effect immediately. Never
    // carry a pre-withdrawal handoff across a gap in eligible revisions.
    const continuity=kind==="window" || kind==="marketplace" ? `,
       'interrupted',o.observedAt>s.observedAt AND EXISTS(
         SELECT 1 FROM ${table} gap WHERE gap.businessId=o.businessId AND gap.${key}=o.${key}
           AND gap.observedAt>s.observedAt AND gap.disposition!='eligible')` : "";
    const marker="#"+kind+"=";
    return [`WHEN substr(s.source,-${marker.length+24},${marker.length})='${marker}' THEN
      (SELECT json_object('identity',o.identity,'observedAt',o.observedAt,'disposition',${status},${fields}${continuity})
       FROM ${table} o ${grant} WHERE o.businessId=s.businessId AND o.${key}=substr(s.source,-24)
         AND o.source=s.source ORDER BY o.${revision} DESC LIMIT 1)`];
  });
  // A recorded trial uses the original plain URL (no adapter fragment).
  if(hasSqliteTable(db,"discovery_trial_bindings"))cases.push(`WHEN s.source LIKE 'https://%' THEN
    (SELECT CAST(t.trialId AS TEXT) FROM discovery_trial_bindings t
      WHERE t.businessId=s.businessId AND t.enabled=1 AND t.serviceId=json_extract(s.evidence,'$.offerId'))`);
  return cases.length ? "CASE "+cases.join(" ")+" END" : "NULL";
}

const sourceRef=/#(window|marketplace|directory|tender|signal|referral)=[a-f0-9]{24}$/;
const lifetime=30*86400000;

// Ranking, direct reads and historical pages use the same scoped, live
// disposition. The recorded buyer discovery decision is a separate fact.
export function finderSourceDisposition(db:Store,now:number){
  const decision=serviceDecision();
  const approved=decision.recognized?decision.ids:[];
  const scopes=new Map<string,ReturnType<typeof scope>>();
  function scope(businessId:string){
    return {global:globalDisposition(businessId,now),channel:channelDisposition(businessId,now)};
  }
  function changes(businessId:string,p:ProspectEvidence & {adapterId?:string},raw:string|null):Partial<ProspectEvidence>{
    const kind=sourceRef.exec(p.source)?.[1];
    if(kind){
      const row=raw && JSON.parse(raw) as SourceFact;
      if(!row || row.identity!==p.identity || row.serviceId!==p.offerId || row.observedAt<p.observedAt)
        return {disposition:"withdrawn"};
      let disposition=row.signal?publicSignalState(row.signal,now,approved):row.disposition;
      if(disposition==="eligible"){
        if(row.observedAt<now-lifetime || (row.deadline!==undefined && row.deadline<=now))disposition="expired";
        else if(row.serviceId && !approved.includes(row.serviceId))disposition="service no longer approved";
        else if(row.observedAt>p.observedAt && (row.interrupted || (kind!=="window" && kind!=="marketplace")))
          disposition="superseded";
      }
      return {disposition,...(row.deadline!==undefined?{deadline:row.deadline}:{}),
        ...(row.permission!==undefined?{permission:row.permission}:{})};
    }
    // Older trial handoffs predate adapterId. Their generated fit label
    // triggers the same exact Sales check and never establishes authority.
    if(p.adapterId==="recorded-requests" ||
      (!p.adapterId && p.sourceKind==="request" && p.fit==="Recorded supported request for "+p.offerId)){
      if(!p.offerId || !approved.includes(p.offerId))return {disposition:"service no longer approved"};
      if(p.observedAt<now-lifetime || (p.deadline!==undefined && p.deadline<=now))return {disposition:"expired"};
      return {disposition:raw && recordedRequestCurrent(Number(raw),p,now)?"eligible":"withdrawn"};
    }
    if(p.sourceKind!=="directory" && p.offerId && decision.version && !approved.includes(p.offerId))
      return {disposition:"service no longer approved"};
    let current=scopes.get(businessId);
    if(!current){current=scope(businessId);scopes.set(businessId,current);}
    return inboundDisposition(businessId,p.source,now,p)??current.global(p)??current.channel(p)??{};
  }
  // Legacy handoffs and qualification rows can outlive the source excerpt.
  // Filter before ranking or paging, checking only the exact scoped revision.
  const available=`json_extract(s.evidence,'$.need')<>'' ${hasSqliteTable(db,"public_request_observations")?`
    AND NOT EXISTS(SELECT 1 FROM public_request_observations cleared
      WHERE cleared.businessId=s.businessId AND cleared.requestKey=substr(s.source,-24)
        AND cleared.observedAt=s.observedAt AND cleared.source=s.source AND cleared.text='')`:""}`;
  return {facts:sourceFactsSql(db),changes,available};
}
