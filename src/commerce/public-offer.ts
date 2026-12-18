import { publishedEditions, type PublishedEdition } from "./edition-publication.js";
import { products } from "./products/index.js";
const escape=(value:string)=>value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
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
  const selections=rankServices(ids,serviceSignals(ids)).filter(r=>r.score>=0 && (!productId || productId===r.serviceId));
  const single=productId?services.find(s=>s.id===productId):undefined;
  if(productId && (!digitalOnly || !single || !selections.length))throw Error("Unavailable product.");
  if(digitalOnly && !test)throw Error("No active test.");
  if((test?.serviceId || digitalOnly) && !selections.length)throw Error("No eligible services.");
  return {address,test,selections,single,digitalOnly};
}

export function publicOffer(email:string,digitalOnly=false,productId?:string){
  return renderOffer(resolveOffer(email,digitalOnly,productId));
}

export const buyerDocumentPath=/^\/(?:services(?:\/([a-z0-9-]+)(?:\/editions\/([1-9][0-9]{0,3}))?)?|products\.rss|sitemap\.xml|robots\.txt)$/;

// Keep exports portable. Only the isolated buyer site has a canonical origin.
export function buyerDocument(email:string,origin:string,path:string){
  const listing=buyerDocumentPath.exec(path);
  if(!listing)throw Error("Invalid buyer path.");
  const url=new URL(origin);
  if(url.protocol!=="https:" || url.origin!==origin ||
    !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname) ||
    /\.(localhost|local|internal)$/.test(url.hostname))throw Error("Invalid buyer origin.");
  const offer=resolveOffer(email,true,listing[1]);
  if(path==="/robots.txt"){
    return {mime:"text/plain",body:`User-agent: *
Disallow: /
Allow: /services$
Allow: /services/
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
  if(listing[2]&&!editions.some(e=>e.path===path))throw Error("Edition unavailable.");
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
    const paths=["/services",...offer.selections.map(s=>"/services/"+s.serviceId),...editions.map(e=>e.path)];
    return {mime:"application/xml",body:`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map(p=>"<url><loc>"+escape(origin+p)+"</loc></url>").join("\n")}
</urlset>`};
  }
  return {mime:"text/html",body:renderOffer(offer,origin+path,editions,editions.find(e=>e.path===path))};
}

function renderOffer(offer:ReturnType<typeof resolveOffer>, canonical?:string,editions:PublishedEdition[]=[],edition?:PublishedEdition){
  const {address,test,selections,single,digitalOnly}=offer;
  const title=edition?edition.title+" · "+single!.name:single?.name;
  const metadata=canonical && single ? JSON.stringify({
    "@context":"https://schema.org","@type":"Product",name:title,
    description:edition?.summary??single.scope,url:canonical,
    offers:{"@type":"Offer",priceCurrency:"AUD",price:(single.priceCents/100).toFixed(2),url:canonical}
  }).replaceAll("<","\\u003c") : "";
  const cards=selections.map(r=>{
    const s=services.find(item=>item.id===r.serviceId)!;
    const subject=encodeURIComponent(edition?s.name+" [edition:"+s.id+":"+edition.idx+"]":s.name+" enquiry");
    const body=encodeURIComponent("Please send me a quote for "+s.keywords[0]+". You may reply about this enquiry only.");
    const product=products.get(s.id);
    const related=editions.filter(e=>e.serviceId===s.id);
    const options=edition?`<p>${escape(edition.summary)}</p><p>Fixed ${escape(edition.format.toUpperCase())} edition · No files required</p>
      <a href="/services/${s.id}">All options</a>`:related.length?`<h2>Ready-made editions</h2><ul>${related.map(e=>
        `<li><a href="${e.path}">${escape(e.title)}</a>${single?"<p>"+escape(e.summary)+"</p>":""}</li>`).join("")}</ul>`:"";
    const details=product&&!edition?`<details><summary>What to provide</summary><p>${escape(s.inputGuide)}</p><strong>Example input</strong><pre>${escape(product.example)}</pre></details>`:"";
    const name=canonical ? `<a href="/services/${s.id}">${escape(s.name)}</a>` : escape(s.name);
    return `<section id="${s.id}">${single?"":"<h2>"+name+"</h2>"}${edition?"":"<p>"+escape(s.scope)+"</p>"}${options}${details}
      <aside><strong>AUD $${(s.priceCents/100).toFixed(2)}</strong><a href="mailto:${address}?subject=${subject}&amp;body=${body}">Request a quote</a></aside></section>`;
  }).join("");
  const version = auditVersion(test?.offerVersion);
  const { amountAud } = auditOfferVersions[version];
  const scope = salesScope("audit", "AUD", version);
  const subject = encodeURIComponent("Supplier price audit enquiry · AUD " + amountAud);
  const body = encodeURIComponent("Please send me a quote for the supplier price audit. You may reply about this enquiry only.");
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title?escape(title):cards?"Digital services":"Supplier price audit"} · Mako</title>
${canonical?`<link rel="canonical" href="${canonical}">`:""}
${editions.length?'<link rel="alternate" type="application/rss+xml" title="New editions" href="/products.rss">':""}
${metadata?`<script type="application/ld+json">${metadata}</script>`:""}
<style>
:root{color-scheme:light dark;--paper:#fafaf9;--ink:#191918;--muted:#585854;--rule:#dededb}
@media(prefers-color-scheme:dark){:root{--paper:#161615;--ink:#fafaf9;--muted:#c1c1bb;--rule:#40403e}}
body{max-width:38rem;margin:auto;padding:clamp(1.25rem,5vw,4rem);background:var(--paper);color:var(--ink);font:17px/1.55 system-ui,sans-serif}
header{font-weight:650;letter-spacing:-.04em}
main{margin:clamp(3rem,11vh,7rem) 0 2rem}
h1{font-size:clamp(2.4rem,8vw,4.5rem);font-weight:550;line-height:1;letter-spacing:-.065em;text-wrap:balance}
section{margin-block:3rem}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere}p,footer{color:var(--muted)}
aside{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:1rem;border-top:1px solid var(--rule);margin-top:2rem;padding:1.5rem 0}
strong{font-size:1.5rem;letter-spacing:-.04em}
main{overflow-wrap:anywhere}li a,section>a{color:inherit;text-underline-offset:.2em}li{margin:.65rem 0}h2 a{color:inherit;text-underline-offset:.15em}
aside a{background:var(--ink);color:var(--paper);padding:.8rem 1.25rem;border-radius:3rem;font-weight:550;text-decoration:none}
a:focus-visible{outline:3px solid currentColor;outline-offset:3px}aside a:focus-visible{outline-offset:-6px}
footer{font-size:.9rem;overflow-wrap:anywhere}
</style>
</head>
<body>
<header>Mako${editions.length?' · <a href="/products.rss" style="color:inherit">New releases</a>':""}</header>
<main>
${cards?"<h1>"+(title?escape(title):"Digital services")+"</h1>"+cards:""}
${test?.serviceId || digitalOnly?"":`<h1>Supplier price audit</h1>
<p>See which prices changed between two supplier lists, with a line-by-line report you can check against your records.</p>
<p>${scope}</p>
<aside><strong>AUD ${amountAud}</strong><a href="mailto:${address}?subject=${subject}&amp;body=${body}">Request a quote</a></aside>`}
<footer>This opens an email to ${address}. Sending it permits a reply about this enquiry only. No order or payment is made. Leave files and payment details out of your first email.</footer>
</main>
</body>
</html>`;
}
