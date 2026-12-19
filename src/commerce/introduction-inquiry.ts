import type Database from "better-sqlite3";
import type {BusinessInbound} from "../integrations/business-sales.js";
import {digest} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {operationStore} from "./commercial-mandate.js";
import {sellerFor,copyFor} from "./introduction-seller.js";
import {approvedServiceIds} from "./service-mandate.js";

const has=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);

// A provider-authenticated reply to a sent introduction inherits the original
// Business and trial. It still needs separate buyer qualification and approval
// of the exact quote before a message can be sent.
export function introductionInquiry(db:Database.Database,account:string,message:BusinessInbound,from:string):string|null|undefined {
  if(!has(db,"communication_effects"))return;
  const effects=db.prepare<[string],{spec:string;receipt:string;claimedAt:number}>(`
    SELECT spec,receipt,claimedAt FROM communication_effects
    WHERE recipient=? AND state='sent' AND receipt IS NOT NULL
      AND json_extract(spec,'$.slot') LIKE 'intro:%'
  `).all(from).filter(e=>{
    const s=JSON.parse(e.spec),r=JSON.parse(e.receipt);
    return s.mailbox===account && s.seller===account && r.threadId===message.threadId;
  });
  if(!effects.length)return;
  if(effects.length!==1 || message.receivedAt<effects[0].claimedAt || message.receivedAt>Date.now())return null;
  const spec=JSON.parse(effects[0].spec) as {businessId:string;offerId:string};
  const seller=sellerFor(spec.businessId);
  const copy=seller?.enabled && seller.seller===account ? copyFor(seller.copyId):undefined;
  if(!copy || copy.account!==account || copy.template!==spec.offerId || !approvedServiceIds().includes(spec.offerId))return null;
  const trial=db.prepare<[string],{experimentId:number|null}>("SELECT experimentId FROM business_copies WHERE id=?").get(copy.id)?.experimentId;
  if(!trial || !operationStore(false,store=>has(store,"discovery_trial_bindings") &&
    !!store.prepare("SELECT 1 FROM discovery_trial_bindings WHERE businessId=? AND trialId=? AND serviceId=? AND enabled=1")
      .get(spec.businessId,trial,spec.offerId)))return null;
  demandStore(db);
  const active=db.prepare<[number],{id:number}>(`SELECT id FROM demand_experiments
    WHERE id=? AND automatic=1 AND closedAt IS NULL AND automaticStop=0`).get(trial);
  if(!active)return null;
  const id="intro-"+digest(JSON.stringify([spec.businessId,from]));
  const prior=db.prepare<[string],{id:string}>("SELECT id FROM sales_leads WHERE lower(email)=?").get(from);
  if(prior && prior.id!==id)return null;
  const existing=db.prepare<[string],{id:string}>("SELECT id FROM sales_leads WHERE id=?").get(id);
  if(existing){
    const link=db.prepare<[string],{experimentId:number}>("SELECT experimentId FROM demand_parallel_leads WHERE leadId=?").get(id);
    if(link?.experimentId!==trial)return null;
  }else{
    db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage)
      VALUES(?,?,?,?,?,'found')`).run(id,from,"mailto:"+from,"Reply to a scoped introduction.",message.receivedAt);
    db.prepare("INSERT INTO demand_parallel_leads(leadId,experimentId) VALUES(?,?)").run(id,trial);
    db.prepare("INSERT INTO business_intake(leadId,copyId) VALUES(?,?)").run(id,copy.id);
  }
  // Only an explicit quote request supplies purchase context. The Owner must
  // still confirm permission on this lead and approve the exact proposal.
  if(/\b(?:please (?:send|provide|prepare)|request(?:ing)?|can (?:you|we) (?:send|have|get)) (?:me |us )?(?:a |the )?quote\b/i.test(message.text)){
    db.prepare(`INSERT OR IGNORE INTO demand_observations(id,experimentId,kind,leadId,evidence,recordedAt,details)
      VALUES(?,?,'conversation',?,?,?,?)`).run("intro-context-"+digest(JSON.stringify([account,message.id])),
        trial,id,message.text.slice(0,1200),message.receivedAt,JSON.stringify({originalInbound:message.id}));
  }
  return id;
}
