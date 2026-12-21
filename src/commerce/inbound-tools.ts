import {createHash} from "node:crypto";
import type {Language} from "./offer-translations.js";

const words:Record<Language,{title:string;manual:string;assisted:string;items:string;result:string;note:string;share:string;refer:string;demo:string}> = {
  en:{title:"Plan your workload",manual:"Manual minutes per item",assisted:"Estimated minutes per item with help",items:"Number of items",result:"Estimated time difference",note:"Use your own estimates. Actual time depends on the agreed scope.",share:"Share this page",refer:"Email a link to someone",demo:"How it works"},
  es:{title:"Planifica tu trabajo",manual:"Minutos manuales por elemento",assisted:"Minutos estimados con ayuda",items:"Número de elementos",result:"Diferencia de tiempo estimada",note:"Usa tus propias estimaciones. El tiempo depende del alcance acordado.",share:"Comparte esta página",refer:"Enviar enlace por correo",demo:"Cómo funciona"},
  fr:{title:"Planifiez votre travail",manual:"Minutes manuelles par élément",assisted:"Minutes estimées avec assistance",items:"Nombre d’éléments",result:"Différence de temps estimée",note:"Utilisez vos estimations. Le temps dépend du périmètre convenu.",share:"Partager cette page",refer:"Envoyer le lien par e-mail",demo:"Comment cela fonctionne"},
  pt:{title:"Planeje seu trabalho",manual:"Minutos manuais por item",assisted:"Minutos estimados com ajuda",items:"Número de itens",result:"Diferença de tempo estimada",note:"Use suas estimativas. O tempo depende do escopo acordado.",share:"Compartilhar esta página",refer:"Enviar link por e-mail",demo:"Como funciona"}
};

// The script is constant so the buyer page can authorise it with a CSP hash.
export const calculatorScript=`if(location.hash==='#shared'){
 document.querySelectorAll('a[data-enquiry]').forEach(a=>{
  a.href=a.href.replace(encodeURIComponent('[source:buyer-page:'),encodeURIComponent('[source:buyer-share:'));
 });
}
document.querySelectorAll('[data-workload]').forEach(box=>{
 const inputs=[...box.querySelectorAll('input')],out=box.querySelector('output');
 const format=new Intl.NumberFormat(document.documentElement.lang,{maximumFractionDigits:1});
 function update(){
  const values=inputs.map(i=>Number(i.value));
  if(inputs.some(i=>!i.validity.valid||i.value==='')||values.some(v=>!Number.isFinite(v))){out.textContent='—';return;}
  const [count,manual,assisted]=values;
  out.textContent=format.format(count*(manual-assisted)/60)+' h';
 }
 inputs.forEach(i=>i.addEventListener('input',update));update();
});`;
export const calculatorHash=createHash("sha256").update(calculatorScript).digest("base64");
export function inboundTools(lang:Language,canonical:string,escape:(s:string)=>string){
  const w=words[lang];
  const referral="mailto:?subject="+encodeURIComponent(w.share)+"&body="+encodeURIComponent(canonical+"#shared");
  return `<section aria-labelledby="workload-title" data-workload>
    <h2 id="workload-title">${w.title}</h2>
    <p>${w.note}</p>
    <label>${w.items}<input type="number" min="0" max="1000000" step="1" value="10"></label>
    <label>${w.manual}<input type="number" min="0" max="100000" step="any" value="10"></label>
    <label>${w.assisted}<input type="number" min="0" max="100000" step="any" value="5"></label>
    <p>${w.result} <output aria-live="polite"></output></p>
    <script>${calculatorScript}</script>
  </section>
  <section><h2>${w.share}</h2><a href="${escape(referral)}">${w.refer}</a></section>`;
}
export function inboundMarker(lang:Language,id:string){
  return "[source:buyer-page:"+lang+":"+id+"]";
}
export function inboundDemo(lang:Language,scope:string,example?:string){
  const w=words[lang];
  const escape=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
  return `<details><summary>${w.demo}</summary><p>${escape(scope)}</p>${example?`<pre lang="en">${escape(example)}</pre>`:""}</details>`;
}
