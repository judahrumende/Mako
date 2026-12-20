import {allServices} from "./service-catalog.js";
import {locales,translated} from "./offer-translations.js";
import {matchService} from "./service-match.js";

const normal=(s:string)=>" "+s.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim()+" ";
const names=allServices.map(service=>({service,terms:locales.filter(l=>l!=="en").map(l=>normal(translated(service,l).name))}));
const variants:Record<string,RegExp>={
  "csv-cleanup":/\b(?:limpieza de archivos? csv|nettoyage de fichiers? csv|limpeza de arquivos? csv|csv bereinigung)\b/,
  "feedback-analysis":/\b(?:analyse des resultats d enquete|analise de pesquisas de satisfacao|customer satisfaction surveys?|encuestas? de satisfaccion del cliente|enquetes? de satisfaction client)\b/,
  sitemap:/\b(?:generacion de sitemap xml|creation de sitemap xml)\b/,
  webvtt:/\bsrt (?:a|vers|para) webvtt\b/
};

export function researchMatch(text:string,allowed:readonly string[]){
  const value=normal(text);
  const matches=names.filter(({terms,service})=>terms.some(word=>value.includes(word))||variants[service.id]?.test(value));
  if(!matches.length)return matchService(text,allowed);
  if(matches.length!==1 || /\b(no|sin|nao|sem|pas|sans|kein|ohne)\b/.test(value))return;
  return matchService(text+" "+matches[0].service.keywords[0],allowed);
}
