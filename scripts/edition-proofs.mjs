import {mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {editionsFor} from "../src/commerce/product-editions.ts";
import {productServices} from "../src/commerce/products/index.ts";
import {fulfilService,verifyService} from "../src/commerce/service-catalog.ts";

// Fixed pre-approved source material only. No Sales, credentials or private drafts.
export function proofs(folder,ids=productServices.map(s=>s.id)){
  const escape=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  const list=[];
  const links=[];
  for(const s of productServices.filter(p=>ids.includes(p.id))){
    const target=join(folder,s.id);
    mkdirSync(target,{recursive:true,mode:0o700});
    const files=editionsFor(s.id).map(({title,summary,input},i)=>{
      const artifact=fulfilService(s.id,input);
      if(!verifyService(s.id,input,artifact))throw Error("Check "+s.id);
      const name=(i+1)+"-"+artifact.filename;
      writeFileSync(join(target,name),artifact.content,{mode:0o600});
      return '<li><a href="'+s.id+'/'+name+'">'+escape(title)+'</a> · '+name.split(".").at(-1).toUpperCase()+'<p>'+escape(summary)+'</p></li>';
    });
    links.push('<a href="#'+s.id+'">'+escape(s.name)+'</a>');
    list.push('<section id="'+s.id+'"><small>AUD $'+(s.priceCents/100).toFixed(2)+'</small><h2>'+escape(s.name)+'</h2><ol>'+files.join("")+'</ol><a href="#top">Back to index</a></section>');
  }
  const page=join(folder,"index.html");
  writeFileSync(page,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Archipelago · Private proof catalogue</title><style>
  :root{color-scheme:light dark}body{max-width:54rem;margin:auto;padding:5vw;font:16px/1.5 system-ui;overflow-wrap:anywhere}
  h1,h2{letter-spacing:-.04em;font-weight:550}h1{font-size:clamp(32px,5vw,68px);line-height:1.05}h2{margin:0}
  a{color:inherit;text-underline-offset:.25em}nav{columns:15rem}nav a{display:block;padding:.25em 0;break-inside:avoid}
  section{padding:2rem 0;border-top:1px solid #8885}small{float:right}p{opacity:.8;margin:.3rem 0 1rem}ol{padding-left:1.4rem}
  </style><main id="top"><h1>Private proof catalogue</h1><p>${list.length} templates · Proposed prices · No orders or publication</p>
  <nav>${links.join("")}</nav><br>${list.join("")}</main></html>`,{mode:0o600});
  return page;
}
