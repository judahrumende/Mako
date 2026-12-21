import {procurementResearchActive} from "./global-refresh.js";
import {ventureCapacity} from "./venture-capacity.js";
import {portfolioDemand,saveDemandDrafts} from "./demand-businesses.js";
import {products} from "./products/index.js";
import {brandIdentity,copySchema,createProductTrial} from "./business-copies.js";
import {serviceOrders} from "./service-orders.js";
import {serviceCosts} from "./service-mandate.js";
import { allServices as services } from "./service-catalog.js";
import { approvedServiceIds } from "./service-mandate.js";
import { matchService, rankServices, serviceSignals } from "./service-discovery.js";
import { createHash } from "node:crypto";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const day=86400000;

type Signal={
  id:string; kind:string; evidence:string; recordedAt:number; details:string|null;
  leadId:string|null; organization:string|null; email:string|null; context:string|null;
  conversationId:string|null; conversationAt:number|null;
};

// A repeated need is one test, even when several buyers have the same problem.
// Keep source text and addresses inside Sales. Neither goes into model prompts.
function opportunity(signal:Signal,now:number,digital:boolean){
  if(signal.kind==="buyer-request"){
    let details;
    try{details=JSON.parse(signal.details??"null");}catch{return;}
    if(details?.fit!=="supported" || typeof details.responseRoute!=="string" || !details.responseRoute.trim())return;
    if(details.deadline && !(Date.parse(details.deadline)+day>now))return;
  }
  const need=signal.evidence.normalize("NFKC").toLowerCase()
    .replace(/https?:\/\/\S+|\S+@\S+/g," ").replace(/[^\p{L}\p{N}]+/gu," ").trim();
  if(digital)return hash(need);
  if(need.length<10)return;
  // An explicit request in public research may justify a local hypothesis.
  // It never creates a contact, consent, draft, order or revenue.
  if(signal.kind==="research" && (!/\b(rfq|seeking|looking for|request for quote|need help|tender)\b/.test(need) ||
     !/\b(reconcil\w*|compar\w*|price change\w*|price list\w*)\b/.test(need)))return;
  if(signal.kind!=="buyer-request" && !/\b(catalogue|catalog|supplier|wholesale|inventory|sku|price list)\b/.test(need))return;
  return hash(need);
}

export function expandTrials(now:number,revision:number){
  if(!commercialEnabled())throw Error("Commercial operation stopped");
  const capacity=ventureCapacity();
  const publicActive=procurementResearchActive();
  const allowed=approvedServiceIds();
  const ranks=rankServices(allowed,serviceSignals(allowed,now));
  // Portfolio ranking orders discovery. An existing business has its own
  // delivery and margin holds, even when another copy sells the same service.
  const held=new Set<number>(),net=new Map<number,number>(),costs=serviceCosts();
  for(const order of serviceOrders()){
    const id=order.experimentId, cost=costs.get(order.reference);
    if(order.reversed || order.review || order.paid && (!order.accepted || !order.transmittedAt || cost===undefined))held.add(id);
    else if(order.paid && cost!==undefined)net.set(id,(net.get(id)??0)+order.priceCents-order.gstCents-cost);
  }
  for(const [id,amount] of net)if(amount<=0)held.add(id);
  const all=services.map(s=>s.id);
  const priorities=new Map(ranks.map(r=>[r.serviceId,r.score]));
  // Serialize admissions with the lifecycle and stop control. Sales is durable
  // first. On restart the next review imports committed trials by their real ID.
  return operationStore(true,operation=>operation.transaction(()=>{
    if(!operation.prepare("SELECT 1 FROM operation WHERE enabled=1 AND revision=?").get(revision))
      throw Error("Mandate changed");
    const scopes=operation.prepare<[],{key:string;state:string}>("SELECT key,state FROM ventures").all();
    const retired=new Set(scopes.filter(v=>v.state==="retired").map(v=>v.key));
    const admitted=new Set(scopes.filter(v=>v.state!=="retired").map(v=>v.key));
    return withSales(db=>db.transaction(()=>{
      const store=demandStore(db);
      copySchema(db);
      const routes=new Map(db.prepare<[],{leadId:string;id:string;template:string;parentId:number;experimentId:number|null}>(
        "SELECT i.leadId,c.id,c.template,c.parentId,c.experimentId FROM business_intake i JOIN business_copies c ON c.id=i.copyId"
      ).all().map(r=>[r.leadId,r]));
      const close=db.prepare("UPDATE demand_experiments SET closedAt=?,closeReason=? WHERE id=? AND closedAt IS NULL AND automatic=1");
      const open=db.prepare<[],{id:number;opportunityKey:string|null;parentId:number|null;startedAt:number}>(
        "SELECT id,opportunityKey,parentId,startedAt FROM demand_experiments WHERE closedAt IS NULL").all();
      const template=store.parallelTemplate(now);
      const running=new Map<string,number>();
      const stopped=new Set(db.prepare<[],{experimentId:number}>(`
        SELECT experimentId FROM demand_time GROUP BY experimentId HAVING SUM(minutes)>=
          (SELECT timeLimitMinutes FROM demand_experiments t WHERE t.id=experimentId)
        UNION SELECT q.experimentId FROM demand_quotes q JOIN sales_messages m ON m.id=q.messageId
          LEFT JOIN demand_order_links l ON l.messageId=q.messageId WHERE m.state='sent'
          GROUP BY q.experimentId HAVING COUNT(DISTINCT q.organizationId)>=10 AND COUNT(l.orderId)=0
      `).all().map(row=>row.experimentId));
      for(const test of open){
        const key="demand:"+test.id;
        if(retired.has(key) && test.opportunityKey){
          close.run(now,"Archived after commercial review.",test.id);
          continue;
        }
        if(template?.serviceId!=="service-template" || template.id!==test.id)admitted.add(key);
        if(test.opportunityKey && test.parentId===template?.id && !stopped.has(test.id) && now-test.startedAt<14*day)running.set(test.opportunityKey,test.id);
      }
      const worldwide=publicActive&&template?.serviceId==="service-template"&&template.closedAt===null&&
        template.market.trim().toLowerCase()==="worldwide";
      const demand=worldwide?portfolioDemand(now,allowed):{available:false,plans:[]};
      db.exec(`CREATE TABLE IF NOT EXISTS demand_signal_trials(
        experimentId INTEGER PRIMARY KEY REFERENCES demand_experiments(id),serviceId TEXT NOT NULL)`);
      const supported=demand.plans.filter(p=>p.state==="trial-candidate").map(p=>p.serviceId);
      // Only pause research-only trials. Linked buyers retain their own
      // independent authority and obligations. Never reopen a closed trial.
      const pause=db.prepare(`UPDATE demand_experiments SET automaticStop=1
        WHERE closedAt IS NULL AND automatic=1 AND automaticStop=0
        AND id IN (SELECT experimentId FROM demand_signal_trials
          WHERE serviceId NOT IN (SELECT value FROM json_each(?)))
        AND NOT EXISTS(SELECT 1 FROM demand_parallel_leads l WHERE l.experimentId=demand_experiments.id)`);
      pause.run(JSON.stringify(supported));
      const resume=db.prepare(`UPDATE demand_experiments SET automaticStop=0
        WHERE closedAt IS NULL AND automatic=1 AND automaticStop=1 AND parentId=?
        AND id IN (SELECT experimentId FROM demand_signal_trials)
        AND (serviceId IN (SELECT value FROM json_each(?)) OR EXISTS(
          SELECT 1 FROM demand_parallel_leads l WHERE l.experimentId=demand_experiments.id))`);
      if(!("readFailed" in demand))saveDemandDrafts(operation,demand.plans,now);
      if(!template)return {created:0,assigned:0};
      const publicKey=(service:string)=>hash(JSON.stringify([products.has(service)?"product":"public-service",template.id,service]));
      db.exec(`CREATE INDEX IF NOT EXISTS parallel_conversations ON demand_observations(leadId,experimentId,kind,recordedAt);
        CREATE INDEX IF NOT EXISTS parallel_messages ON sales_messages(leadId);
        CREATE TABLE IF NOT EXISTS parallel_sources(
          sourceId TEXT PRIMARY KEY, experimentId INTEGER NOT NULL REFERENCES demand_experiments(id),
          recordedAt INTEGER NOT NULL);`);
      // Search evidence can only seed private research. Actual buyer contact
      // requires independent recorded permission and the original conversation.
      const signals=db.prepare<[number,number,number,number],Signal>(`
        WITH signals AS (
          SELECT id,kind,evidence,leadId,details,recordedAt FROM demand_observations
            WHERE experimentId=? AND (kind IN ('buyer-request','conversation') OR (kind='research' AND leadId IS NULL AND sourceUrl IS NOT NULL))
          UNION ALL
          SELECT 'inbound:'||i.id,'inbound',i.subject||' '||i.text,i.leadId,NULL,i.receivedAt FROM sales_inbound i
            WHERE i.receivedAt>=? AND i.id=(SELECT id FROM sales_inbound
              WHERE leadId=i.leadId ORDER BY receivedAt DESC,rowid DESC LIMIT 1)
        )
        SELECT s.*,COALESCE(o.organizationId,l.id) organization,l.email,
          c.id conversationId,c.evidence context,c.recordedAt conversationAt
        FROM signals s LEFT JOIN sales_leads l ON l.id=s.leadId
        LEFT JOIN demand_organizations o ON o.leadId=l.id
        LEFT JOIN demand_observations c ON c.id=(SELECT id FROM demand_observations
          WHERE leadId=l.id AND experimentId=? AND kind='conversation' ORDER BY recordedAt DESC LIMIT 1)
        WHERE NOT EXISTS(SELECT 1 FROM parallel_sources p WHERE p.sourceId=s.id)
          AND (s.leadId IS NULL OR (l.stage='qualified' AND l.email IS NOT NULL AND l.consentAt>0
            AND COALESCE(l.consentExpiresAt,l.consentAt+2592000000)>?
            AND NOT EXISTS(SELECT 1 FROM sales_messages m WHERE m.leadId=l.id)
            AND NOT EXISTS(SELECT 1 FROM demand_parallel_leads a WHERE a.leadId=l.id)
            AND NOT EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)))
        ORDER BY s.leadId IS NULL,CASE s.kind WHEN 'buyer-request' THEN 0 WHEN 'conversation' THEN 1 WHEN 'inbound' THEN 2 ELSE 3 END,s.recordedAt,s.id
      `).all(template.id,template.startedAt,template.id,now);
      const brands=new Map(db.prepare<[],{id:string;brand:string;template:string;experimentId:number|null;parentId:number|null}>(
        "SELECT id,brand,template,experimentId,parentId FROM business_copies").all().map(r=>[brandIdentity(r.brand),r]));
      const tag=db.prepare("INSERT INTO business_intake(leadId,copyId) VALUES(?,?)");
      const occupied=new Set<string>(),addresses=new Set<string>();
      for(const l of db.prepare<[],{id:string;email:string|null}>(`
        SELECT COALESCE(o.organizationId,l.id) id,l.email FROM sales_leads l
        LEFT JOIN demand_organizations o ON o.leadId=l.id
        WHERE EXISTS(SELECT 1 FROM demand_parallel_leads a WHERE a.leadId=l.id)
          OR EXISTS(SELECT 1 FROM sales_messages m WHERE m.leadId=l.id)
          OR EXISTS(SELECT 1 FROM sales_suppressed x WHERE x.email=l.email)`).all()){
        occupied.add(l.id);
        if(l.email)addresses.add(l.email.toLowerCase());
      }
      const known=db.prepare("SELECT 1 FROM demand_experiments WHERE opportunityKey=?");
      const record=db.prepare("INSERT INTO parallel_sources VALUES(?,?,?)");
      const link=db.prepare("INSERT INTO demand_parallel_leads(leadId,experimentId) VALUES(?,?)");
      const context=db.prepare(`INSERT INTO demand_observations(id,experimentId,kind,leadId,evidence,recordedAt,details)
        VALUES(?,?,'conversation',?,?,?,?)`);
      let created=0,assigned=0;
      const labels=new Map<string,Set<string>>();
      const prefix=/^\s*\[([^\]]+)\]/;
      for(const s of signals){
        if(!s.leadId)continue;
        for(const text of [s.context,s.evidence]){
          const value=prefix.exec(text??"")?.[1];
          if(!value)continue;
          const seen=labels.get(s.leadId)??new Set<string>();
          seen.add(brandIdentity(value));
          labels.set(s.leadId,seen);
        }
      }
      const candidates=signals.map(raw=>{
        const signal={...raw,evidence:raw.evidence.replace(prefix,"").trim()};
        const serviceId=matchService(signal.evidence,all);
        return {signal,serviceId,score:serviceId?(priorities.get(serviceId)??-2):0};
      }).sort((a,b)=>b.score-a.score);
      const assignService=db.prepare("UPDATE demand_experiments SET serviceId=? WHERE id=? AND automatic=1");
      for(const {signal,serviceId,score} of candidates){
        // A precise [Brand] prefix in the recorded buyer context binds
        // the qualified lead. Unknown or conflicting labels never fall back.
        const saved=signal.leadId ? routes.get(signal.leadId) : undefined;
        const tags=signal.leadId?labels.get(signal.leadId):undefined;
        const named=tags?brands.get([...tags][0]):undefined;
        if(tags && (tags.size!==1 || !named || named.id.startsWith("auto-") || saved && named.id!==saved.id))continue;
        const route=saved??named;
        if(serviceId && !allowed.includes(serviceId))continue;
        if(route && (route.parentId!==null && route.parentId!==template.id || route.template!==(serviceId??"supplier-audit")))continue;
        if(route && !serviceId && (template.offerVersion!=="standard" ||
          !/\b(supplier|wholesale|sku|catalogue|inventory|price list)\b/i.test(signal.evidence)))continue;
        if(!route && score<0)continue;
        if(serviceId && signal.context && matchService(signal.context.replace(prefix,""),all)!==serviceId)continue;
        if(serviceId && signal.kind==="research" && !/\b(rfq|looking for|request for quote|seeking|tender|need help)\b/i.test(signal.evidence))continue;
        if(!serviceId && (template.serviceId || (allowed.length && !/\b(supplier|wholesale|sku|catalogue|inventory|price list)\b/i.test(signal.evidence))))continue;
        if(signal.recordedAt>now || signal.recordedAt<now-30*day ||
           signal.organization && occupied.has(signal.organization) ||
           signal.email && addresses.has(signal.email.toLowerCase()))continue;
        const fingerprint=opportunity(signal,now,!!serviceId);
        if(!fingerprint)continue;
        // Buyer-specific wording must not split the default product into
        // competing businesses. Explicit named copies keep their own key.
        const key=route ? hash("business:"+route.id)
          : serviceId && (products.has(serviceId)||running.has(publicKey(serviceId))) ? publicKey(serviceId)
          : hash(JSON.stringify([template.id,template.market,template.channel,template.offerVersion,serviceId,fingerprint]));
        let id=running.get(key);
        if(route?.experimentId && route.experimentId!==id)continue;
        if(id && held.has(id))continue;
        if(!id){
          if(admitted.size>=capacity || known.get(key))continue;
          const focus=/\bsku\b/i.test(signal.evidence)?"SKU matching":
            /\b(inventory|stock)\b/i.test(signal.evidence)?"inventory reconciliation":
            /\b(catalog|catalogue)\b/i.test(signal.evidence)?"catalogue comparison":"supplier price changes";
          id=store.startParallel({parentId:template.id,opportunityKey:key,market:template.market,now,
            hypothesis: serviceId ? "Test "+services.find(s=>s.id===serviceId)!.name+" for need "+fingerprint.slice(0,12) : "Validate "+focus+" for recorded need "+fingerprint.slice(0,12)+
              " using the approved "+template.offerVersion+" audit. Measure distinct offers, acceptance and contribution."});
          if(serviceId){
            assignService.run(serviceId,id);
            if(!route)createProductTrial(db,serviceId,id,template.id);
          }
          if(route && !db.prepare("UPDATE business_copies SET experimentId=? WHERE id=? AND experimentId IS NULL")
            .run(id,route.id).changes)throw Error("Business already assigned");
          created++;
          running.set(key,id);
          admitted.add("demand:"+id);
        }
        record.run(signal.id,id,signal.recordedAt);
        if(!signal.leadId || !signal.organization || !signal.email)continue;
        if(named && !saved){
          tag.run(signal.leadId,named.id);
          db.prepare("UPDATE business_copies SET parentId=? WHERE id=?").run(template.id,named.id);
        }
        link.run(signal.leadId,id);
        if(signal.conversationId && signal.context && signal.conversationAt){
          context.run("parallel-"+hash(signal.conversationId),id,signal.leadId,signal.context,
            signal.conversationAt,JSON.stringify({originalObservation:signal.conversationId,originalExperiment:template.id}));
        }
        else if(serviceId && signal.kind==="inbound"){
          // The owner already qualified this sender. Preserve the real enquiry
          // as evidence without requiring them to retype the conversation.
          context.run("parallel-"+hash(signal.id),id,signal.leadId,signal.evidence.slice(0,1200),
            signal.recordedAt,JSON.stringify({originalInbound:signal.id}));
        }
        occupied.add(signal.organization);
        addresses.add(signal.email.toLowerCase());
        assigned++;
      }
      // Actual inbound and scoped sales evidence take precedence. Public
      // demand can create a private, zero-budget service trial only. No
      // prospect, permission, buyer identity or paid assignment is invented.
      let publicTrials=0;
      const existing=db.prepare("SELECT 1 FROM demand_experiments WHERE serviceId=? AND (closedAt IS NULL OR parentId=?)");
      const observe=db.prepare(`INSERT INTO demand_observations
        (id,experimentId,kind,sourceUrl,evidence,recordedAt,details) VALUES(?,?,'research',?,?,?,?)`);
      for(const plan of demand.plans){
        if(admitted.size>=capacity||template.serviceId!=="service-template")break;
        const service=plan.serviceId;
        if(!service||plan.state!=="trial-candidate"||(priorities.get(service)??-2)<0||
           existing.get(service,template.id)||known.get(publicKey(service)))continue;
        const hypothesis="Validate "+plan.name+" for "+plan.candidateBuyers+
          " distinct public buyer signals. Verify eligibility, delivery and costs before quoting.";
        const id=store.startParallel({parentId:template.id,opportunityKey:publicKey(service),
          market:template.market,hypothesis,now});
        assignService.run(service,id);
        db.prepare("INSERT INTO demand_signal_trials VALUES(?,?)").run(id,service);
        createProductTrial(db,service,id,template.id);
        for(const example of plan.examples){
          const ref="public-demand-"+hash(JSON.stringify([id,example.id]));
          observe.run(ref,id,example.url,hypothesis,now,JSON.stringify({fit:"unverified",
            sourceDigest:plan.sourceDigest,noticeId:example.id,published:example.published,
            expiresAt:example.deadline,market:example.country}));
        }
        admitted.add("demand:"+id);
        publicTrials++;created++;
      }
      resume.run(template.id,JSON.stringify(supported));
      return {created,assigned,publicTrials,demandAvailable:demand.available,
        // Only curated labels and aggregate counts enter Chief context.
        opportunities:demand.plans.slice(0,10).map(({key,name,market,candidateBuyers,state})=>
          ({key,name,market,candidateBuyers,state}))};
    }).immediate());
  }).immediate());
}
