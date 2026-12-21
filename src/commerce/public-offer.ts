import {buyerGuide,industryContent,industryLinks,industryPages} from "./buyer-guide.js";
import {calculatorHash,inboundDemo,inboundMarker,inboundTools} from "./inbound-tools.js";
import {currentReferenceRates,displayCurrencies,estimatedPrice,referenceRateUrl,type ReferenceRates} from "./reference-currencies.js";
import {deliveryCopy} from "./buyer-delivery-copy.js";
import {copy,languages,locales,localPath,translated,type Language} from "./offer-translations.js";
import { publishedEditions, type PublishedEdition } from "./edition-publication.js";
import { products } from "./products/index.js";
const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
import { approvedServiceIds } from "./service-mandate.js";
import { rankServices, serviceSignals } from "./service-discovery.js";
import { allServices as services } from "./service-catalog.js";
import { demandStore } from "../sales-demand.js";
import { auditOfferVersions, auditVersion, salesEmail, salesScope, withSales } from "../sales-store.js";

// This document is self-contained and may leave the private dashboard. Only
// the validated public reply address and published catalog fields belong here.
function resolveOffer(email: string, digitalOnly:boolean,productId?:string) {
  if (typeof email !== "string" || !/^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(email))
    throw Error("Choose a single public sales address.");
  const address = salesEmail(email);
  const test = withSales(db => demandStore(db).current());
  if (test?.blocker) throw Error("Review the current demand test before exporting.");
  const ids=approvedServiceIds();
  const ranked=rankServices(ids,serviceSignals(ids)).filter(r=>r.score>=0);
  const selections=ranked.filter(r=>!productId || productId===r.serviceId);
  const single=productId?services.find(s=>s.id===productId):undefined;
  if(productId && (!digitalOnly || !single || !selections.length))throw Error("Unavailable product.");
  if(digitalOnly && !test)throw Error("No active test.");
  if((test?.serviceId || digitalOnly) && !selections.length)throw Error("No eligible services.");
  return {address,test,selections,single,digitalOnly,industryIds:ranked.map(r=>r.serviceId)};
}

export function publicOffer(email:string,digitalOnly=false,productId?:string){
  return renderOffer(resolveOffer(email,digitalOnly,productId));
}

export const buyerDocumentPath=/^\/(?:(?:(es|fr|pt)\/)?services(?:\/([a-z0-9-]+)(?:\/editions\/([1-9][0-9]{0,3}))?)?|(?:(es|fr|pt)\/)?industries\/([a-z0-9-]+)|products\.rss|sitemap\.xml|robots\.txt)$/;

// Keep exports portable. Only the isolated buyer site has a canonical origin.
export function buyerDocument(email:string,origin:string,path:string,rates:ReferenceRates|undefined=currentReferenceRates()){
  const listing=buyerDocumentPath.exec(path);
  if(!listing)throw Error("Invalid buyer path.");
  const url=new URL(origin);
  if(url.protocol!=="https:" || url.origin!==origin ||
    !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname) ||
    /\.(localhost|local|internal)$/.test(url.hostname))throw Error("Invalid buyer origin.");
  const lang=(listing[1]??listing[4]??"en") as Language;
  const basePath=lang==="en"?path:path.slice(3);
  const offer=resolveOffer(email,true,listing[2]);
  if(path==="/robots.txt"){
    return {mime:"text/plain",body:`User-agent: *
Disallow: /
Allow: /services$
Allow: /services/
Allow: /industries/
${locales.slice(1).map(l=>"Allow: /"+l+"/services$\nAllow: /"+l+"/services/\nAllow: /"+l+"/industries/").join("\n")}
Allow: /sitemap.xml$
Allow: /products.rss$
Sitemap: ${origin}/sitemap.xml
`};
  }
  let editions:PublishedEdition[]=[];
  try{
    const eligible=new Set(offer.selections.map(s=>s.serviceId));
    editions=publishedEditions().filter(e=>eligible.has(e.serviceId));
  }catch{ /* A stale edition approval cannot hide unrelated standard services. */ }
  if(listing[3]&&!editions.some(e=>e.path===basePath))throw Error("Edition unavailable.");
  if(path==="/products.rss"){
    if(!editions.length)throw Error("No published editions.");
    const entries=editions.sort((a,b)=>b.releasedAt-a.releasedAt||a.path.localeCompare(b.path)).map(e=>{
      const link=origin+e.path;
      const product=services.find(s=>s.id===e.serviceId)!;
      return `<item><title>${escape(product.name+" · "+e.title)}</title><link>${escape(link)}</link>
<description>${escape(e.summary)} · AUD $${(product.priceCents/100).toFixed(2)}</description>
<guid>${escape(link)}</guid><pubDate>${new Date(e.releasedAt).toUTCString()}</pubDate></item>`;
    });
    return {mime:"application/rss+xml",body:`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Mako downloads</title><link>${escape(origin)}/services</link>
<description>New digital editions</description>${entries.join("\n")}</channel></rss>`};
  }
  if(path==="/sitemap.xml"){
    const paths=["/services",...offer.selections.map(s=>"/services/"+s.serviceId),...industryPages("en",offer.selections.map(s=>s.serviceId)).map(g=>"/industries/"+g.id),...editions.map(e=>e.path)];
    return {mime:"application/xml",body:`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${paths.flatMap(p=>locales.map(l=>"<url><loc>"+escape(origin+localPath(l,p))+"</loc>"+alternates(origin,p,"xhtml:link")+"</url>")).join("\n")}
</urlset>`};
  }
  if(listing[5]){
    const page=industryPages(lang,offer.selections.map(s=>s.serviceId)).find(g=>g.id===listing[5]);
    if(!page)throw Error("Industry page unavailable.");
    return {mime:"text/html",body:`<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(page.title)} · Mako</title>
<meta name="description" content="${escape(page.description)}">
<link rel="canonical" href="${origin+path}">${alternates(origin,basePath)}
<style>:root{color-scheme:light dark;font:17px/1.55 system-ui}body{max-width:38rem;margin:4rem auto;padding:0 1.25rem}a{color:inherit;text-underline-offset:.2em}nav{display:flex;gap:1rem;flex-wrap:wrap}li{margin:2rem 0}h1{line-height:1.1;letter-spacing:-.04em}a:focus-visible{outline:3px solid;outline-offset:3px}</style>
</head><body><header><a href="${localPath(lang,"/services")}">Mako</a>
<nav>${locales.map(l=>`<a lang="${l}" href="${localPath(l,basePath)}"${l===lang?' aria-current="page"':""}>${languages[l]}</a>`).join("")}</nav></header>
<main>${industryContent(lang,page)}${industryLinks(lang,offer.selections.map(s=>s.serviceId))}</main></body></html>`};
  }
  return {mime:"text/html",body:renderOffer(offer,origin+path,editions,editions.find(e=>e.path===basePath),lang,basePath,rates)};
}

function alternates(origin:string,path:string,tag="link"){
  return [...locales,"x-default" as const].map(l=>
    `<${tag} rel="alternate" hreflang="${l}" href="${origin}${localPath(l==="x-default"?"en":l,path)}"/>`).join("");
}

function renderOffer(offer:ReturnType<typeof resolveOffer>, canonical?:string,editions:PublishedEdition[]=[],edition?:PublishedEdition,lang:Language="en",path="/services",rates?:ReferenceRates){
  const {address,test,selections,single,digitalOnly,industryIds}=offer;
  const t=copy[lang],item=single&&translated(single,lang);
  const title=edition?edition.title+" · "+item!.name:item?.name;
  const description=item?.scope??t.intro;
  const nav=canonical?`<nav aria-label="${t.language}">${locales.map(code=>
    `<a lang="${code}" href="${localPath(code,path)}"${code===lang?' aria-current="page"':""}>${languages[code]}</a>`).join("")}</nav>`:"";
  const metadata=canonical && single ? JSON.stringify({
    "@context":"https://schema.org","@type":"Product",name:title,
    description:edition?.summary??description,url:canonical,
    offers:{"@type":"Offer",priceCurrency:"AUD",price:(single.priceCents/100).toFixed(2),url:canonical}
  }).replaceAll("<","\\u003c") : "";
  const delivery=deliveryCopy[lang];
  const cards=selections.map(r=>{
    const s=services.find(item=>item.id===r.serviceId)!;
    const local=translated(s,lang);
    const subject=encodeURIComponent(edition?s.name+" [edition:"+s.id+":"+edition.idx+"]":s.name+" enquiry");
    const message=lang==="en"?"Please send me a quote for "+s.keywords[0]+". You may reply about this enquiry only.":
      t.mail+" "+local.name+" ("+s.keywords[0]+"). "+t.consent;
    const body=encodeURIComponent(message+(canonical?"\n"+inboundMarker(lang,s.id):""));
    const product=products.get(s.id),href=localPath(lang,"/services/"+s.id);
    const related=editions.filter(e=>e.serviceId===s.id);
    const options=edition?`<p lang="en">${escape(edition.summary)}</p><p>${escape(edition.format.toUpperCase())} · ${t.fixed}</p>
      <a href="${href}">${t.options}</a>`:related.length?`<h2>${t.editions}</h2><ul>${related.map(e=>
        `<li lang="en"><a href="${localPath(lang,e.path)}">${escape(e.title)}</a>${single?"<p>"+escape(e.summary)+"</p>":""}</li>`).join("")}</ul>`:"";
    const details=!edition && (product || lang!=="en")?`<details><summary>${lang==="en"?t.details:t.original}</summary>
      ${lang==="en"?"":`<p lang="en">${escape(s.scope)}</p>`}<p lang="en">${escape(s.inputGuide)}</p>
      ${product?`<strong>${t.example}</strong><pre lang="en">${escape(product.example)}</pre>`:""}</details>`:"";
    const name=canonical ? `<a href="${href}">${escape(local.name)}</a>` : escape(local.name);
    const price=lang==="en"?"AUD $"+(s.priceCents/100).toFixed(2):
      new Intl.NumberFormat(lang,{style:"currency",currency:"AUD",currencyDisplay:"code"}).format(s.priceCents/100);
    const estimates=canonical && single && rates ? displayCurrencies.map(currency=>{
      const price=estimatedPrice(s.priceCents,currency,rates,lang);
      return price?`<li>${escape(price)}</li>`:"";
    }).join(""):"";
    const currencyDetails=estimates?`<details><summary>${delivery.estimates}</summary><ul>${estimates}</ul>
      <p>${delivery.rate} · <a href="${referenceRateUrl}">${rates!.date}</a></p></details>`:"";
    const demo=canonical && single && !edition?inboundDemo(lang,local.scope,product?.example):"";
    return `<section id="${s.id}">${single?"":"<h2>"+name+"</h2>"}${edition?"":"<p>"+escape(local.scope)+"</p>"}${options}${details}${demo}
      <aside><strong>${price}</strong><a data-enquiry href="mailto:${address}?subject=${subject}&amp;body=${body}">${t.quote}</a></aside>${currencyDetails}${canonical && single && !estimates?`<p>${delivery.unavailable}</p>`:""}${single?`<p>${delivery.settlement}</p><p>${delivery.delivery}</p>`:""}</section>`;
  }).join("");
  const version = auditVersion(test?.offerVersion);
  const { amountAud } = auditOfferVersions[version];
  const scope = salesScope("audit", "AUD", version);
  const subject = encodeURIComponent("Supplier price audit enquiry · AUD " + amountAud);
  const body = encodeURIComponent("Please send me a quote for the supplier price audit. You may reply about this enquiry only.");
  return `<!doctype html>
<html lang="${lang==="en"?"en-AU":lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${calculatorHash}'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title?escape(title):cards?t.catalog:"Supplier price audit"} · Mako</title>
${canonical?`<link rel="canonical" href="${canonical}">
${alternates(new URL(canonical).origin,path)}
<meta name="description" content="${escape(description)}">
<meta property="og:title" content="${escape(title??t.catalog)}">
<meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${canonical}">`:""}
${editions.length?'<link rel="alternate" type="application/rss+xml" title="New editions" href="/products.rss">':""}
${metadata?`<script type="application/ld+json">${metadata}</script>`:""}
<style>
:root{color-scheme:light dark;--paper:#fafaf9;--ink:#191918;--muted:#585854;--rule:#dededb}
@media(prefers-color-scheme:dark){:root{--paper:#161615;--ink:#fafaf9;--muted:#c1c1bb;--rule:#40403e}}
body{max-width:38rem;margin:auto;padding:clamp(1.25rem,5vw,4rem);background:var(--paper);color:var(--ink);font:17px/1.55 system-ui,sans-serif}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.75rem;font-weight:650}
header a,nav a{color:inherit;text-underline-offset:.24em}
nav{display:flex;flex-wrap:wrap;gap:.15rem 1rem;font-size:.9rem;font-weight:400}
nav a{display:inline-flex;align-items:center;min-height:44px;color:var(--muted);text-decoration:none}
nav a:hover,nav [aria-current]{text-decoration:underline;color:var(--ink)}
nav [aria-current]{font-weight:650}summary{padding-block:.6rem}
main{margin:clamp(3rem,11vh,7rem) 0 2rem}
h1{font-size:clamp(2.4rem,8vw,4.5rem);font-weight:550;line-height:1;letter-spacing:-.065em;text-wrap:balance}
section{margin-block:3rem}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere}p,footer{color:var(--muted)}
aside{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:1rem;border-top:1px solid var(--rule);margin-top:2rem;padding:1.5rem 0}
strong{font-size:1.5rem;letter-spacing:-.04em}
main{overflow-wrap:anywhere}li a,section>a,details a{color:inherit;text-underline-offset:.2em}li{margin:.65rem 0}h2 a{color:inherit;text-underline-offset:.15em}
label:has(input){display:block;margin:.75rem 0}input{display:block;font:inherit;color:inherit;background:transparent;border:1px solid var(--rule);border-radius:.5rem;padding:.35rem;max-width:100%;box-sizing:border-box}output{font-weight:650}
aside a{background:var(--ink);color:var(--paper);padding:.8rem 1.25rem;border-radius:3rem;font-weight:550;text-decoration:none}
a:focus-visible{outline:3px solid currentColor;outline-offset:3px}aside a:focus-visible{outline-offset:-6px}
footer{font-size:.9rem;overflow-wrap:anywhere}
@media(max-width:480px){main{margin-block:2rem}h1{letter-spacing:-.045em}section{margin-block:1.5rem}aside{margin-top:1rem;padding-block:1rem}aside a{text-align:center;flex:1 0 60%}}
</style>
</head>
<body>
<header>${canonical?`<a href="${localPath(lang,"/services")}">Mako</a>`:"Mako"}${editions.length?`<a href="/products.rss">${t.new}</a>`:""}${nav}</header>
<main>
${cards?"<h1>"+(title?escape(title):t.catalog)+"</h1>"+(canonical&&!single?"<p>"+t.intro+"</p>"+buyerGuide(lang,selections.map(s=>s.serviceId)):"")+cards:""}
${canonical && single && !edition?inboundTools(lang,canonical,escape):""}
${canonical && single && !edition?industryLinks(lang,industryIds,single.id):""}
${test?.serviceId || digitalOnly?"":`<h1>Supplier price audit</h1>
<p>See which prices changed between two supplier lists, with a line-by-line report you can check against your records.</p>
<p>${scope}</p>
<aside><strong>AUD ${amountAud}</strong><a href="mailto:${address}?subject=${subject}&amp;body=${body}">Request a quote</a></aside>`}
<footer>${t.email} ${address}. ${t.notice}</footer>
</main>
</body>
</html>`;
}
