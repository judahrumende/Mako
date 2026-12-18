import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import {renderBusinessPlan} from "./business-templates.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { readSales } from "../sales-store.js";
import { auditVersions, demandChannels, demandStore } from "../sales-demand.js";
import { workerCreation } from "../worker-approval.js";
import { growthSnapshot } from "./growth-service.js";
import { readUsage } from "../state/provider-usage.js";
import { operationStore } from "./commercial-mandate.js";
import { teamRoster, withCommercialJobs } from "./team-dispatch.js";
import { allServices as services } from "./service-catalog.js";
import { serviceOrders } from "./service-orders.js";
import { approvedServiceIds, serviceCosts } from "./service-mandate.js";
import type { VentureInput } from "./ventures.js";

type Trial = {
  snapshot:string|null; brand:string|null; serviceId:string|null; automatic:number; withdrawn:number; focus:string; id: number; channel: typeof demandChannels[number]; offerVersion: typeof auditVersions[number];
  startedAt: number; closedAt: number | null; offers: number; pending: number; orders: number;
  timeLimitMinutes: number; minutes: number;
};

// The Sales screen shows only recent experiments. Read all attributed counts in one
// statement, without fetching or passing buyer details or owner free text to jobs.
function trials(now: number) {
  return readSales(db => {
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_experiments'").get())return [];
    const parent=demandStore(db,undefined,false).parallelTemplate(now);
    const copies=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='business_copies'").get()
      ? "business_copies" : "(SELECT NULL AS experimentId,NULL AS snapshot,NULL AS brand WHERE 0)";
    return db.prepare<[number,number|null], Trial>(`
      WITH quotes AS (
        SELECT q.experimentId,
          COUNT(DISTINCT CASE WHEN m.state='sent' THEN q.organizationId END) AS offers,
          COUNT(l.orderId) AS orders,
          SUM(CASE WHEN m.state IS NOT 'sent' OR (l.orderId IS NULL AND
            (q.expiresAt IS NULL OR q.expiresAt>=? OR EXISTS (
              SELECT 1 FROM sales_replies r WHERE r.leadId=m.leadId AND r.receivedAt BETWEEN m.sentAt AND q.expiresAt
              AND NOT EXISTS (SELECT 1 FROM sales_leads s WHERE s.id=m.leadId AND s.stage='declined')
            ))) THEN 1 ELSE 0 END) AS pending
        FROM demand_quotes q LEFT JOIN sales_messages m ON m.id=q.messageId
        LEFT JOIN demand_order_links l ON l.messageId=q.messageId GROUP BY q.experimentId
      ), effort AS (SELECT experimentId,SUM(minutes) AS minutes FROM demand_time GROUP BY experimentId)
      SELECT bc.snapshot,bc.brand,t.serviceId,t.automatic, (t.automatic=1 AND t.parentId IS NOT ?) withdrawn,
        CASE WHEN t.automatic=0 THEN ''
          WHEN t.hypothesis LIKE 'Validate SKU matching %' THEN 'SKU matching'
          WHEN t.hypothesis LIKE 'Validate inventory reconciliation %' THEN 'Inventory reconciliation'
          WHEN t.hypothesis LIKE 'Validate catalogue comparison %' THEN 'Catalogue comparison'
          ELSE 'Supplier price changes' END focus,
        t.id,t.channel,t.offerVersion,t.startedAt,t.closedAt,t.timeLimitMinutes,
        COALESCE(e.minutes,0) AS minutes,COALESCE(q.orders,0) AS orders,
        COALESCE(q.offers,0) AS offers,COALESCE(q.pending,0) AS pending
      FROM demand_experiments t LEFT JOIN ${copies} bc ON bc.experimentId=t.id LEFT JOIN quotes q ON q.experimentId=t.id
      LEFT JOIN effort e ON e.experimentId=t.id WHERE t.id>0 ORDER BY t.id
    `).all(now,parent?.id??null);
  }) ?? [];
}

// Quote drafts have no exposure. Only sent quotes assigned to this service
// count. A live reply, an uncertain send, or an unmatched order holds the trial.
function serviceResults(now:number){
  type Result={id:number;serviceId:string;offers:number;orders:number;unsettled:number};
  const quotes=readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_quotes'").get())return [];
    const hasOrders=db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_orders'").get();
    const orders=hasOrders?"service_orders":"(SELECT NULL messageId,NULL reference,NULL serviceId,NULL experimentId,NULL leadId,NULL priceCents WHERE 0)";
    return db.prepare<[number],Result>(`
      SELECT q.experimentId id,q.serviceId,
        COUNT(DISTINCT CASE WHEN m.state='sent' THEN COALESCE(o.organizationId,m.leadId) END) offers,
        COUNT(s.reference) orders,
        SUM(CASE WHEN m.state IS NULL OR m.state IN ('sending','unconfirmed') OR a.experimentId IS NOT q.experimentId
          OR (s.reference IS NOT NULL AND (m.state!='sent' OR s.priceCents!=q.priceCents OR
            s.experimentId!=q.experimentId OR s.serviceId!=q.serviceId OR s.leadId!=m.leadId))
          OR (s.reference IS NULL AND (q.expiresAt>=? OR EXISTS(
            SELECT 1 FROM sales_replies r JOIN sales_leads l ON l.id=r.leadId
            WHERE r.leadId=m.leadId AND r.receivedAt BETWEEN m.sentAt AND q.expiresAt AND l.stage!='declined'
          ))) THEN 1 ELSE 0 END) unsettled
      FROM service_quotes q LEFT JOIN sales_messages m ON m.id=q.messageId
      LEFT JOIN demand_organizations o ON o.leadId=m.leadId
      LEFT JOIN demand_parallel_leads a ON a.leadId=m.leadId
      LEFT JOIN ${orders} s ON s.messageId=q.messageId GROUP BY q.experimentId,q.serviceId`).all(now);
  }) ?? [];
  const byTrial=new Map<number,Result>();
  for(const q of quotes){
    if(byTrial.has(q.id))q.unsettled++;
    byTrial.set(q.id,q);
  }
  const costs=serviceCosts();
  const balances=new Map<number,{pending:boolean;net:number;count:number;attempts:number;transmitted:number;accepted:number;reversed:number}>();
  for(const o of serviceOrders()){
    const b=balances.get(o.experimentId)??{pending:false,net:0,count:0,attempts:0,transmitted:0,accepted:0,reversed:0};
    b.count++;
    const cost=costs.get(o.reference);
    b.attempts+=o.downloadAttempts;
    if(o.reversed)b.reversed++;
    const transmitted=o.transmittedAt!==null && o.transmittedAt>=o.issuedAt && o.transmittedAt<=now;
    if(transmitted)b.transmitted++;
    const accepted=transmitted && o.paid && !o.reversed && o.ready && !o.review && o.accepted;
    if(accepted)b.accepted++;
    if(!accepted || byTrial.get(o.experimentId)?.serviceId!==o.serviceId ||
       !Number.isSafeInteger(o.gstCents) || o.gstCents<0 || o.gstCents>o.priceCents ||
       cost===undefined || !Number.isSafeInteger(cost) || cost<0) b.pending=true;
    else b.net+=o.priceCents-o.gstCents-cost;
    balances.set(o.experimentId,b);
  }
  return {byTrial,balances};
}

export function ventureEvidence(now: number, growth = growthSnapshot()): VentureInput[] {
  const inputs: VentureInput[] = [];
  const service=serviceResults(now);
  const allowed=approvedServiceIds();
  const unresolved = readSales(db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_parallel_leads'").get())return new Set<number>();
    const quotes=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='service_quotes'").get()
      ? "service_quotes" : "(SELECT NULL AS messageId WHERE 0)";
    return new Set(db.prepare<[number],{experimentId:number}>(`
      SELECT DISTINCT a.experimentId FROM demand_parallel_leads a
      JOIN sales_messages m ON a.leadId=m.leadId
      LEFT JOIN ${quotes} sq ON sq.messageId=m.id
      WHERE m.state IN ('sending','unconfirmed') OR
        (m.state='draft' AND sq.messageId IS NULL AND (m.quoteExpiresAt IS NULL OR m.quoteExpiresAt>=?))
      `).all(now).map(r=>r.experimentId));
  }) ?? new Set<number>();
  const hasOperations=existsSync(join(fleetDirectory(),"commercial-operation.db"));
  const active = hasOperations ? operationStore(false, db => {
    type Row = { key: string; managerId: string; startedAt: number };
    const result = new Map<string, Row>();
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ventures'").get()) {
      for (const row of db.prepare<[], Row>("SELECT key,managerId,startedAt FROM ventures WHERE state!='retired'").all()) {
        result.set(row.key, row);
      }
    }
    return result;
  }) : new Map<string,{key:string;managerId:string;startedAt:number}>();
  const retired = hasOperations ? operationStore(false, db => new Set(db.prepare("SELECT 1 FROM sqlite_master WHERE name='ventures'").get() ? db.prepare<[],{key:string}>("SELECT key FROM ventures WHERE state='retired' AND key LIKE 'demand:%'").all().map(row=>row.key) : [])) : new Set<string>();
  const allocated = new Set(growth.costAllocations.filter(c => c.category === "cash").map(c => c.sourceId));
  const tools = businessSalesStatus();
  // Refuse attribution if the per-order totals omit a loss or shared cost.
  const assignedNet = growth.economics.reduce((sum, r) => sum + r.contributionBeforeSharedCostsCents, 0) -
    growth.costAllocations.reduce((sum, r) => sum + (r.target.startsWith("test:") ? r.amountCents : 0), 0);
  const verified = assignedNet <= growth.contributionCents && !tools.pending && !tools.unreportedCalls && !tools.unreportedReadCalls && growth.configured && growth.reconciled && growth.review && growth.review.reconciledAt <= now &&
    !growth.unallocatedCash && !growth.unallocatedLabor && !growth.unallocatedPurchases && !growth.missingTax.length &&
    growth.providerCosts?.every(c => c.costNanos === 0 || (c.costNanos !== null && allocated.has(c.sourceId)));
  const holds = !!(growth.review?.holdsCents || growth.review?.otherCommitmentsCents ||
    growth.customerCorrections || growth.dueFollowUps || growth.pilots.some(p => p.activePaid && !p.accepted));
  const balances = new Map<number, { net: number; count: number; pending: boolean }>();
  const orders = new Map(growth.orders.map(o => [o.invoiceId, o]));
  const open = new Map(growth.workers.filter(w => w.closedAt === null).map(w => [w.agentId, w]));
  const committed = new Set([...open.values()].map(w => w.reference));
  for (const row of growth.economics) {
    if (row.experimentId === null) continue;
    const order = orders.get(row.reference);
    const b = balances.get(row.experimentId) ?? { net: 0, count: 0, pending: false };
    b.net += row.contributionBeforeSharedCostsCents;
    b.count++;
    b.pending ||= !order?.paid || !order.deliveryReceipt || !order.accepted || committed.has(row.reference);
    balances.set(row.experimentId, b);
  }
  const acquisition = new Map<string, number>();
  for (const c of growth.costAllocations) acquisition.set(c.target, (acquisition.get(c.target) ?? 0) + c.amountCents);
  for (const t of trials(now)) {
    if (retired.has("demand:"+t.id)) continue;
    if (!auditVersions.includes(t.offerVersion) || !demandChannels.includes(t.channel) || t.startedAt > now) continue;
    if(t.serviceId==="service-template")continue;
    const capability=services.find(s=>s.id===t.serviceId);
    const quotes=service.byTrial.get(t.id);
    if(t.serviceId){
      if(!capability || (quotes && quotes.serviceId!==t.serviceId) || t.offers || t.orders || balances.has(t.id))t.pending++;
      t.offers=quotes?.offers??0;
      t.orders=quotes?.orders??0;
      t.pending+=quotes?.unsettled??0;
      if(!allowed.includes(t.serviceId))t.withdrawn=1;
    }else if(quotes || service.balances.has(t.id))t.pending++;
    const delivery=t.serviceId ? service.balances.get(t.id) : undefined;
    const b = t.serviceId ? delivery : balances.get(t.id);
    const summary=delivery ? `Download attempts: ${delivery.attempts}. Orders transmitted: ${delivery.transmitted}. ` +
      `Customer acceptances on active payments: ${delivery.accepted}. Reversed payments: ${delivery.reversed}.` : "";
    const pending = holds || unresolved.has(t.id) || !!t.pending || !!b?.pending || (b?.count ?? 0) !== t.orders;
    const net = (b?.net ?? 0) - (acquisition.get("test:" + t.id) ?? 0);
    const ended = t.closedAt ?? Math.min(now, t.startedAt + 14 * 86_400_000);
    const stopped = !!t.withdrawn || t.closedAt !== null || now >= t.startedAt + 14 * 86_400_000 ||
      t.minutes >= t.timeLimitMinutes || (t.offers >= 10 && !t.orders);
    const fair = ended <= now && ended - t.startedAt >= 48 * 3600000 && t.minutes > 0 &&
      (t.offers >= 10 || t.orders > 0 && net < 0);
    // Preserve previously admitted trials through closure. Do not fill the
    // portfolio with abandoned, stale experiments on the first launch.
    if (!t.automatic && stopped && !active.has("demand:" + t.id) && !(verified && !pending && (fair || net > 0))) continue;
    const saved:ReturnType<typeof renderBusinessPlan>|null=t.snapshot?JSON.parse(t.snapshot):null;
    const play=renderBusinessPlan({template:capability?.id??"supplier-audit",brand:t.brand??"Trial "+t.id,
      market:saved?.market,audience:saved?.audience,voice:saved?.voice},t.offerVersion);
    const step=pending?"Resolve outstanding obligations first.":net>0?"Protect verified contribution.":stopped?play.plans.D.action:
      play.plans.A.action+" "+play.plans.B.when+" "+play.plans.B.action+" "+play.plans.C.when+" "+play.plans.C.action;
    inputs.push({
      key: "demand:" + t.id, name: (t.brand || capability?.name || t.focus || t.offerVersion + " audit") + " · " + t.channel + " #" + t.id,
      brief: (t.snapshot?play.offer+" Tone "+play.voice+". ":"")+"Evaluate the " + (capability?.name || t.offerVersion + " audit") + " through " + t.channel + ". "+step+" "+play.preparation[5],
      startedAt: t.startedAt, endedAt:ended, exposure: t.offers, pending, orders:t.orders, minutes:t.minutes, automatic:!!t.automatic,
      netCents: verified && !pending && Number.isSafeInteger(net) ? net : null,
      completed: stopped && fair, stopped, priority: stopped ? 0 : 1,
      deliverySummary: summary || undefined,
      evidence: t.offers + " distinct offers, " + t.orders + " linked orders, " + t.minutes + " minutes. " +
        (stopped ? "Acquisition stopped." : "Test open.") + (summary ? " "+summary : ""),
    });
  }
  // Funded work is an open commitment. Its costs are already attributed to orders
  // above, so never count the same receipts as independent team profit.
  for (const team of teamRoster()) {
    const worker = open.get(team.managerId);
    const start = worker && workerCreation(worker.jobId)?.confirmedAt;
    if (!start || start > now) continue;
    inputs.push({
      key: team.businessId, name: "Service team · " + team.managerId, managerId: team.managerId,
      brief: "Coordinate the existing funded assignment.", startedAt: start, exposure: 0,
      netCents: null, pending: true, completed: false, priority: 2,
      evidence: "Funded assignment with " + team.agentIds.length + " supporting agents.",
    });
  }
  // The live roster intentionally excludes closed reservations. Archive only
  // previously admitted teams with verified fulfillment and idle member queues.
  const missing = new Map([...active].filter(([key]) => key.startsWith("method-")));
  for (const input of inputs) missing.delete(input.key);
  if (missing.size && verified && !holds) {
    const resolved = new Set<string>();
    for (const w of growth.workers) {
      if (w.releasedAt !== null) continue;
      const approved = workerCreation(w.jobId);
      if (!approved?.confirmedAt || !approved.reserved || approved.reference !== w.reference ||
          approved.request.id !== w.agentId) return inputs;
      const { method, plan, revision } = approved.assignment;
      const key = "method-" + method + "-plan-" + plan + "-" + revision;
      const old = missing.get(key);
      if (!old) continue;
      const order = orders.get(w.reference);
      if (!w.closedAt || w.closedAt > now || !order?.paid || !order.accepted || !order.deliveryReceipt) {
        missing.delete(key);
        continue;
      }
      try {
        const busy = withCommercialJobs(w.agentId, (_, db) =>
          readUsage(db).unresolved || db.prepare("SELECT 1 FROM agent_jobs WHERE state IN ('queued','running')").get(), true);
        if (busy) missing.delete(key);
        else if (w.agentId === old.managerId) resolved.add(key);
      } catch { missing.delete(key); }
    }
    for (const [key, old] of missing) if (resolved.has(key)) inputs.push({
      ...old, name: "Service team · " + old.managerId, brief: "Funded assignment complete.",
      exposure: 0, netCents: null, pending: false, completed: true, stopped: true, resolved: true,
      priority: 0, evidence: "All funded commitments closed. Profit attributed to the original orders.",
    });
  }
  return inputs;
}
