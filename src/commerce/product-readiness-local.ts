import { activeMandate } from "../operating-mandate.js";
import { readFinanceDatabase } from "../manual-finance.js";
import { productServices } from "./products/index.js";
import { fulfilService, verifyService } from "./service-catalog.js";
import { products } from "./products/index.js";
export function productReadiness(id:string) {
  const s=productServices.find(s=>s.id===id), p=products.get(id);
  if(!s||!p)throw Error("Choose a downloadable product.");
  const blockers:string[]=[];
  const mandate=activeMandate();
  if(!mandate?.terms.customerReplies)blockers.push("Confirm the operating mandate and customer replies permission.");
  const finance=readFinanceDatabase(db=>{
    const tables=new Set(db.prepare<[],{name:string}>("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
    return {bank:tables.has("bank_details")&&!!db.prepare("SELECT 1 FROM bank_details").get(),
      identity:tables.has("business_identity")&&!!db.prepare("SELECT 1 FROM business_identity").get()};
  });
  if(!finance?.bank||!finance.identity)blockers.push("Confirm seller identity and bank details in Finance.");
  const port=Number(process.env.ARCHIPELAGO_PRODUCT_PORT);
  let origin:string|undefined;
  try{const u=new URL(process.env.ARCHIPELAGO_PRODUCT_ORIGIN??"");if(u.protocol==="https:"&&u.href===u.origin+"/")origin=u.origin;}catch{}
  if(!origin||!Number.isInteger(port)||port<1024||port>65535)blockers.push("Configure the isolated buyer listener and HTTPS origin.");
  const file=fulfilService(id,p.example);
  return {template:id,scope:s.scope,priceCents:s.priceCents,sampleVerified:verifyService(id,p.example,file),
    blockers,origin:origin??null,publication:"Requires separate owner approval for each branded copy.",
    externalReachability:"Unverified. Verify the public HTTPS address independently.",
    ownerActions:["Approve publication and exact quote","Issue invoice after buyer acceptance","Match exact bank deposit","Record costs and separate buyer acceptance"]};
}
