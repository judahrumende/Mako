import {parentPort,workerData} from "node:worker_threads";
import {allServices} from "./service-catalog.js";
import {matchService} from "./service-match.js";

const offers=allServices.map(s=>s.id);
// Additional exact phrases for the same narrow services. These only
// route evidence for review. They cannot establish eligibility.
const translations=[
  ["csv-cleanup",/\b(?:limpieza de (?:archivos? )?csv|nettoyage de fichiers? csv|limpeza de arquivos? csv|csv bereinigung)\b/],
  ["feedback-analysis",/\b(?:analisis de encuestas|analyse des resultats d enquete|analise de pesquisas de satisfacao)\b/],
  ["sitemap",/\b(?:generacion de sitemap xml|creation de sitemap xml)\b/],
  ["webvtt",/\bsrt (?:a|vers|para) webvtt\b/]
] as const;
function classify(text:string){
  const normalized=text.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ");
  const translated=translations.filter(([,re])=>re.test(normalized));
  if(translated.length){
    if(translated.length>1 || /\b(no|sin|nao|sem|pas|sans|kein|ohne)\b/.test(normalized))return;
    const service=allServices.find(s=>s.id===translated[0][0])!;
    return matchService(text+" "+service.keywords[0],offers);
  }
  // A survey commission can create follow-on analysis work. It does not
  // prove that the issuer has a usable export or wants analysis separately.
  if(/\b(customer satisfaction surveys?|encuestas? de satisfaccion del cliente|enquetes? de satisfaction client)\b/.test(normalized)
    && !/\b(no|sin|sans|pas)\b/.test(normalized)){
    return matchService(text+" feedback analysis",offers);
  }
  return matchService(text,offers);
}
parentPort!.postMessage((workerData as string[]).map(classify));
