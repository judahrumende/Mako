import {createHash} from "node:crypto";
import {procurementDay as day,procurementJson,procurementRecord as record,procurementText as text} from "./procurement-json.js";
import type {GlobalNotice} from "./global-notice.js";

export function parseFranceNotices(payload:unknown,now:number):GlobalNotice[]{
  const data=record(payload);
  if(!Array.isArray(data?.results))throw Error("Invalid BOAMP response.");
  const result:GlobalNotice[]=[],seen=new Set<string>();
  for(const raw of data.results.slice(0,100)){
    const n=record(raw);
    if(!n || !["FNS","MAPA"].includes(text(n.famille,10)) ||
      n.nature!=="APPEL_OFFRE" || n.etat!=="INITIAL")continue;
    const id=text(n.idweb,20),buyer=text(n.nomacheteur,200),title=text(n.objet,400);
    const published=Date.parse(text(n.dateparution,10)+"T00:00:00+01:00");
    const deadline=Date.parse(text(n.datelimitereponse,40));
    if(!/^\d{2}-\d{4,8}$/.test(id) || !buyer || !title || !Number.isFinite(published) ||
      published>now || published<now-30*day || !Number.isFinite(deadline) || deadline<=now || seen.has(id))continue;
    seen.add(id);
    // BOAMP does not supply a stable organisation ID in these fields. The
    // name-derived key is provisional and cannot establish buyer identity.
    const nameKey=createHash("sha256").update(buyer.normalize("NFKC").toLowerCase()).digest("hex");
    result.push({id:"fr-boamp:"+id,buyerId:"fr-name:"+nameKey,buyer,country:"FR",title,published,deadline,
      url:"https://www.boamp.fr/pages/avis/?q=idweb:"+id});
  }
  return result;
}
export async function fetchFrance(signal:AbortSignal):Promise<GlobalNotice[]>{
  const now=Date.now(),date=new Date(now-29*day).toISOString().slice(0,10);
  const rows=new Map<string,GlobalNotice>();
  for(let page=0;page<5;page++){
    const url=new URL("https://boamp-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/boamp/records");
    url.search=new URLSearchParams({
      select:"idweb,objet,famille,dateparution,datelimitereponse,nomacheteur,nature,etat",
      where:"dateparution >= date'"+date+"' AND datelimitereponse > now() AND (famille = 'FNS' OR famille = 'MAPA') AND nature = 'APPEL_OFFRE' AND etat = 'INITIAL'",
      order_by:"dateparution desc, idweb desc",limit:"100",offset:String(page*100)
    }).toString();
    const data=await procurementJson(url,signal);
    for(const row of parseFranceNotices(data,Date.now()))rows.set(row.id,row);
    const meta=record(data)!;
    if(!Array.isArray(meta.results) || meta.results.length<100 ||
      (typeof meta.total_count==="number" && (page+1)*100>=meta.total_count))break;
  }
  return [...rows.values()];
}
