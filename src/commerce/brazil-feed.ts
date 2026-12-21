import {setTimeout as delay} from "node:timers/promises";
import {procurementDay as day,procurementJson,procurementRecord as record,procurementText as text} from "./procurement-json.js";
import type {GlobalNotice} from "./global-notice.js";

// PNCP timestamps use Brasília time. Reject timestamps without a complete time.
function brasilia(v:unknown){
  const s=text(v,32);
  return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(s)?Date.parse(s+"-03:00"):NaN;
}
export function parseBrazilNotices(payload:unknown,now:number):GlobalNotice[]{
  const data=record(payload);
  if(!Array.isArray(data?.data))throw Error("Invalid PNCP response.");
  const result:GlobalNotice[]=[],seen=new Set<string>();
  for(const raw of data.data.slice(0,100)){
    const n=record(raw),org=record(n?.orgaoEntidade);
    if(!n || !org || n.situacaoCompraId!==1)continue;
    const control=text(n.numeroControlePNCP,50),cnpj=text(org.cnpj,14);
    const parts=/^(\d{14})-1-(\d{6})\/(\d{4})$/.exec(control);
    const buyer=text(org.razaoSocial,200),title=text(n.objetoCompra,400);
    const published=brasilia(n.dataPublicacaoPncp),deadline=brasilia(n.dataEncerramentoProposta);
    const opened=brasilia(n.dataAberturaProposta);
    if(!parts || parts[1]!==cnpj || !buyer || !title || !Number.isFinite(opened) || opened>now ||
      !Number.isFinite(published) || published>now || published<now-30*day ||
      !Number.isFinite(deadline) || deadline<=now || seen.has(control))continue;
    seen.add(control);
    result.push({id:"br-pncp:"+control,buyerId:"br-cnpj:"+cnpj,buyer,country:"BR",title,published,deadline,
      url:"https://www.pncp.gov.br/app/editais/"+cnpj+"/"+parts[3]+"/"+Number(parts[2])});
  }
  return result;
}
export async function fetchBrazil(signal:AbortSignal):Promise<GlobalNotice[]>{
  const now=Date.now();
  const date=(n:number)=>new Date(n-3*3600000).toISOString().slice(0,10).replaceAll("-","");
  const rows=new Map<string,GlobalNotice>();
  // Bound requests to four common modalities and two pages each.
  let requested=false;
  for(const modality of [6,4,8,9]){
    for(let page=1;page<=2;page++){
      const url=new URL("https://www.pncp.gov.br/api/consulta/v1/contratacoes/publicacao");
      url.search=new URLSearchParams({dataInicial:date(now-7*day),dataFinal:date(now),
        codigoModalidadeContratacao:String(modality),pagina:String(page),tamanhoPagina:"50"}).toString();
      if(requested)await delay(2500,undefined,{signal});
      requested=true;
      const data=await procurementJson(url,signal);
      for(const row of parseBrazilNotices(data,Date.now()))rows.set(row.id,row);
      const meta=record(data)!;
      if(typeof meta.paginasRestantes!=="number" || meta.paginasRestantes<=0)break;
    }
  }
  return [...rows.values()];
}
