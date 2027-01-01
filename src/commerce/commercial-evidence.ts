import {businessSalesStatus} from "../integrations/business-sales.js";
import type {growthSnapshot} from "./growth-snapshot.js";
import {auditVersions,demandChannels,demandStore} from "../sales-demand.js";
import {readSales} from "../sales-store.js";
import {serviceOrders} from "./service-orders.js";
import {serviceCosts,serviceCostComponents,serviceLabor} from "./service-mandate.js";

type Quote = {
  messageId:string; trial:number; serviceId:string; price:number; expires:number;
  state:string|null; sentAt:number|null; leadId:string|null; organization:string|null;
  assigned:number|null; reference:string|null; orderLead:string|null; orderTrial:number|null;
  orderService:string|null; orderPrice:number|null; replied:number;
};

export type ServiceTrialFacts = {
  serviceId:string; offers:number; orders:number; pending:boolean; completed:number;
  contribution:number|null; attempts:number; transmitted:number; accepted:number; reversed:number;
};

// A recorded order is usable only with its own sent quote and assigned buyer.
// No buyer identifiers or message contents leave this reader.
export function serviceTrialFacts(now:number){
  const source=readSales(db=>{
    const exists=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(name);
    const separate=new Set<number>();
    if(exists("business_copies"))for(const r of db.prepare<[],{experimentId:number}>(
      "SELECT experimentId FROM business_copies WHERE experimentId IS NOT NULL AND id NOT LIKE 'auto-%'").all())separate.add(r.experimentId);
    if(!exists("service_quotes"))return {quotes:[] as Quote[],separate};
    const organizations=exists("demand_organizations")?"demand_organizations":"(SELECT NULL leadId,NULL organizationId WHERE 0)";
    const assignments=exists("demand_parallel_leads")?"demand_parallel_leads":"(SELECT NULL leadId,NULL experimentId WHERE 0)";
    const orders=exists("service_orders")?"service_orders":
      "(SELECT NULL reference,NULL messageId,NULL leadId,NULL experimentId,NULL serviceId,NULL priceCents WHERE 0)";
    const quotes=db.prepare<[],Quote>(`
      SELECT q.messageId,q.experimentId trial,q.serviceId,q.priceCents price,q.expiresAt expires,
        m.state,m.sentAt,m.leadId,COALESCE(o.organizationId,m.leadId) organization,
        a.experimentId assigned,s.reference,s.leadId orderLead,s.experimentId orderTrial,
        s.serviceId orderService,s.priceCents orderPrice,
        EXISTS(SELECT 1 FROM sales_replies r JOIN sales_leads l ON l.id=r.leadId
          WHERE r.leadId=m.leadId AND r.receivedAt BETWEEN m.sentAt AND q.expiresAt AND l.stage!='declined') replied
      FROM service_quotes q LEFT JOIN sales_messages m ON m.id=q.messageId
      LEFT JOIN ${organizations} o ON o.leadId=m.leadId
      LEFT JOIN ${assignments} a ON a.leadId=m.leadId
      LEFT JOIN ${orders} s ON s.messageId=q.messageId
    `).all();
    return {quotes,separate};
  });
  const separate=source?.separate??new Set<number>();
  const byTrial=new Map<number,ServiceTrialFacts>();
  const orders=new Map(serviceOrders().map(o=>[o.reference,o]));
  const costs=serviceCosts();
  const components=serviceCostComponents();
  const labor=serviceLabor();
  const organizations=new Map<number,Set<string>>();
  const linked=new Set<string>();
  const genericOrganizations=new Map<string,Set<string>>();
  function facts(id:number,serviceId:string){
    let f=byTrial.get(id);
    if(!f){f={serviceId,offers:0,orders:0,pending:false,completed:0,contribution:0,attempts:0,transmitted:0,accepted:0,reversed:0};byTrial.set(id,f);}
    return f;
  }
  for(const q of source?.quotes??[]){
    const f=facts(q.trial,q.serviceId);
    const sent=q.state==="sent" && q.sentAt!==null && q.sentAt<=now;
    const assigned=q.assigned===q.trial && f.serviceId===q.serviceId && !!q.leadId;
    if(sent && assigned && q.organization){
      const orgs=organizations.get(q.trial)??new Set<string>();
      orgs.add(q.organization);organizations.set(q.trial,orgs);f.offers=orgs.size;
      if(!separate.has(q.trial)){
        const generic=genericOrganizations.get(q.serviceId)??new Set<string>();
        generic.add(q.organization);genericOrganizations.set(q.serviceId,generic);
      }
    }
    const order=q.reference?orders.get(q.reference):undefined;
    const matched=!!order && sent && assigned && q.orderLead===q.leadId && q.orderTrial===q.trial &&
      q.orderService===q.serviceId && q.orderPrice===q.price && Number.isSafeInteger(q.price) && q.price>0;
    if(q.state==="sending" || q.state==="unconfirmed" || !q.state || !assigned ||
       (q.state==="sent" && !sent) || (q.reference && !matched) ||
       (sent && !q.reference && (q.expires>=now || q.replied)))f.pending=true;
    if(!order || !matched)continue;
    linked.add(order.reference);
    f.orders++; f.attempts+=order.downloadAttempts??0;
    if(order.reversed)f.reversed++;
    const transmitted=order.transmittedAt!==null && order.transmittedAt>=order.issuedAt && order.transmittedAt<=now;
    if(transmitted)f.transmitted++;
    const accepted=transmitted && order.paid && !order.reversed && order.ready && !order.review && order.accepted;
    if(accepted)f.accepted++;
    const cost=costs.get(order.reference);
    const component=components.get(order.reference);
    const ownerLabor=labor.get(order.reference);
    if(!accepted || order.currency!=="AUD" || !Number.isSafeInteger(order.gstCents) ||
       order.gstCents<0 || order.gstCents>order.priceCents || !component || !component.acquisitionRecorded || !component.feeRecorded ||
       !Number.isSafeInteger(component.acquisitionCents) || component.acquisitionCents<0 ||
       !Number.isSafeInteger(component.feeCents) || component.feeCents<0 ||
       cost===undefined || !Number.isSafeInteger(cost) || cost<0 || !ownerLabor ||
       !Number.isSafeInteger(ownerLabor.costCents) || ownerLabor.costCents<0){f.pending=true;continue;}
    f.completed++;
    f.contribution!+=order.priceCents-order.gstCents-cost-component.acquisitionCents-component.feeCents-ownerLabor.costCents;
  }
  // An orphaned order must never contribute to a different trial.
  for(const o of orders.values())if(!linked.has(o.reference)){
    const f=facts(o.experimentId,o.serviceId);
    f.pending=true;
  }
  for(const f of byTrial.values())if(f.pending)f.contribution=null;
  return {byTrial,separate,genericOffers:new Map([...genericOrganizations].map(([id,orgs])=>[id,orgs.size])),available:source!==undefined};
}

// Contribution is a bounded observation before shared costs. Unknown provider
// usage, incomplete allocation and stale reconciliation cannot establish it.
export function commercialAccountingVerified(growth:ReturnType<typeof growthSnapshot>,now:number){
  const allocated=new Set(growth.costAllocations.filter(c=>c.category==="cash").map(c=>c.sourceId));
  const tools=businessSalesStatus();
  const assignedNet=growth.economics.reduce((sum,r)=>sum+r.contributionBeforeSharedCostsCents,0)-
    growth.costAllocations.reduce((sum,r)=>sum+(r.target.startsWith("test:")?r.amountCents:0),0);
  return Boolean(assignedNet<=growth.contributionCents && !tools.pending && !tools.unreportedCalls &&
    !tools.unreportedReadCalls && growth.configured && growth.reconciled && growth.review &&
    growth.review.reconciledAt<=now && !growth.unallocatedCash && !growth.unallocatedLabor &&
    !growth.unallocatedPurchases && !growth.missingTax.length && growth.providerCosts &&
    growth.providerCosts.every(c=>c.costNanos===0 || (c.costNanos!==null && allocated.has(c.sourceId))));
}

type Trial = {
  snapshot:string|null; brand:string|null; serviceId:string|null; automatic:number; withdrawn:number; focus:string; id: number; channel: typeof demandChannels[number]; offerVersion: typeof auditVersions[number];
  market:string; businessCeilingMills:number;
  startedAt: number; closedAt: number | null; offers: number; pending: number; orders: number;
  timeLimitMinutes: number; minutes: number;
};

// The Sales screen shows only recent experiments. Read all attributed counts in one
// statement, without fetching or passing buyer details or owner free text to jobs.
export function ventureTrials(now: number) {
  return readSales(db => {
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get())return [];
    const parent=demandStore(db,undefined,false).parallelTemplate(now);
    const copies=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_copies'").get()
      ? "business_copies" : "(SELECT NULL AS experimentId,NULL AS snapshot,NULL AS brand WHERE 0)";
    return db.prepare<[number,number|null], Trial>(`
      WITH args AS (SELECT ? now), quote_facts AS (
        SELECT q.experimentId,COALESCE(o.organizationId,q.organizationId,m.leadId) organization,
          m.state,m.sentAt,q.expiresAt,l.orderId,
          CASE WHEN l.orderId IS NOT NULL AND m.state='sent' AND m.sentAt IS NOT NULL
            AND so.leadId=m.leadId AND r.leadId=m.leadId AND r.receivedAt>=m.sentAt
            AND (q.expiresAt IS NULL OR r.receivedAt<=q.expiresAt) AND so.amountCents=q.amountCents
            AND ((m.quoteCurrency IS NOT NULL AND m.quoteVersion IS NOT NULL
              AND so.currency=m.quoteCurrency AND so.version=m.quoteVersion)
              OR ((m.quoteCurrency IS NULL OR m.quoteVersion IS NULL) AND so.scope=q.scope))
            THEN 1 ELSE 0 END matched,
          EXISTS(SELECT 1 FROM sales_replies r2 JOIN sales_leads s ON s.id=r2.leadId
            WHERE r2.leadId=m.leadId AND r2.receivedAt BETWEEN m.sentAt AND q.expiresAt AND s.stage!='declined') replied
        FROM demand_quotes q LEFT JOIN sales_messages m ON m.id=q.messageId
        LEFT JOIN demand_organizations o ON o.leadId=m.leadId
        LEFT JOIN demand_order_links l ON l.messageId=q.messageId
        LEFT JOIN sales_orders so ON so.orderId=l.orderId LEFT JOIN sales_replies r ON r.id=so.replyId
      ), quotes AS (
        SELECT experimentId,
          COUNT(DISTINCT CASE WHEN state='sent' AND sentAt IS NOT NULL AND sentAt<=(SELECT now FROM args) THEN organization END) offers,
          COUNT(CASE WHEN matched=1 THEN orderId END) orders,
          SUM(CASE WHEN state IS NULL OR state IN ('sending','unconfirmed') OR
            (orderId IS NOT NULL AND matched=0) OR
            (state='sent' AND (sentAt IS NULL OR sentAt>(SELECT now FROM args) OR
              (orderId IS NULL AND (expiresAt IS NULL OR expiresAt>=(SELECT now FROM args) OR replied))))
            THEN 1 ELSE 0 END) pending
        FROM quote_facts GROUP BY experimentId
      ), effort AS (SELECT experimentId,SUM(minutes) AS minutes FROM demand_time GROUP BY experimentId)
      SELECT bc.snapshot,bc.brand,t.serviceId,t.automatic, (t.automatic=1 AND (t.parentId IS NOT ? OR t.automaticStop=1)) withdrawn,
        CASE WHEN t.automatic=0 THEN ''
          WHEN t.hypothesis LIKE 'Validate SKU matching %' THEN 'SKU matching'
          WHEN t.hypothesis LIKE 'Validate inventory reconciliation %' THEN 'Inventory reconciliation'
          WHEN t.hypothesis LIKE 'Validate catalogue comparison %' THEN 'Catalogue comparison'
          ELSE 'Supplier price changes' END focus,
        t.id,t.channel,t.offerVersion,t.market,t.businessCeilingMills,t.startedAt,t.closedAt,t.timeLimitMinutes,
        COALESCE(e.minutes,0) AS minutes,COALESCE(q.orders,0) AS orders,
        COALESCE(q.offers,0) AS offers,COALESCE(q.pending,0) AS pending
      FROM demand_experiments t LEFT JOIN ${copies} bc ON bc.experimentId=t.id LEFT JOIN quotes q ON q.experimentId=t.id
      LEFT JOIN effort e ON e.experimentId=t.id WHERE t.id>0 ORDER BY t.id
    `).all(now,parent?.id??null);
  }) ?? [];
}
