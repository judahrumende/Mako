import library from "../business-library.json" with {type:"json"};
import { studio } from "./studio.js";
import { media } from "./media.js";
import { tools } from "./tools.js";
import type { Service } from "../service-catalog.js";

export const products = new Map([...studio,...tools,...media].map(p=>[p.id,p]));
// Public names describe the actual one-off download. Broader research
// concepts (including external distribution) stay in the private plan.
export const productServices:Service[] = library.flatMap(t=>{
  const p=products.get(t.id);
  if(!p)return [];
  if(!t.price || !p.keywords[0])throw Error("Incomplete product specification "+t.id);
  const title=p.keywords[0].replace(/\b(ai|cv|faq)\b/gi,k=>k.toUpperCase())
    .replace(/\b(english|australian)\b/g,k=>k[0].toUpperCase()+k.slice(1));
  return [{
    id:p.id,name:title[0].toUpperCase()+title.slice(1),
    priceCents:t.price*100,scope:p.scope,inputGuide:p.inputGuide,
    keywords:p.keywords,minutes:15
  }];
});
