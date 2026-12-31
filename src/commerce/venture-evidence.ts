import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import {renderBusinessPlan} from "./business-templates.js";
import { readSales } from "../sales-store.js";
import { auditVersions, demandChannels } from "../sales-demand.js";
import { workerCreation } from "../worker-approval.js";
import { growthSnapshot } from "./growth-service.js";
import { readUsage } from "../state/provider-usage.js";
import { operationStore } from "./commercial-mandate.js";
import { teamRoster, withCommercialJobs } from "./team-dispatch.js";
import { allServices as services } from "./service-catalog.js";
import { serviceTrialFacts, commercialAccountingVerified, ventureTrials } from "./commercial-evidence.js";
import { approvedServiceIds } from "./service-mandate.js";
import { readScopedCommercialSources,readScopedCommercialBuyerExposureEvidence } from "./commercial-funnel.js";
import type { VentureInput } from "./ventures.js";


function buyerExposureForTrial(trialId:number,serviceId:string|null,now:number){
  if(!Number.isSafeInteger(trialId) || !serviceId || !approvedServiceIds().includes(serviceId) ||
    !existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  try{
    const bindings=operationStore(false,db=>{
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='discovery_trial_bindings'").get())return [];
      return db.prepare<[number],{businessId:string;trialId:number;serviceId:string}>(`
        SELECT businessId,trialId,serviceId FROM discovery_trial_bindings WHERE trialId=? AND enabled=1`).all(trialId);
    });
    if(bindings.length!==1)return;
    const binding=bindings[0];
    if(binding.serviceId!==serviceId || !binding.businessId)return;
    const active=readSales(db=>{
      const row=db.prepare("SELECT id,serviceId,closedAt,automaticStop,startedAt FROM demand_experiments WHERE id=?")
        .get(trialId) as {id:number;serviceId:string|null;closedAt:number|null;automaticStop:number;startedAt:number}|undefined;
      return !!row && row.id===binding.trialId && row.serviceId===binding.serviceId && row.closedAt===null &&
        row.automaticStop===0 && row.startedAt<=now && row.startedAt>now-14*86400000;
    });
    if(!active)return;
    const scoped=readScopedCommercialSources(binding.businessId,trialId,now);
    if(scoped.availability!=="available" || !scoped.sources.length)return;
    const sources=scoped.sources;
    if(new Set(sources).size!==sources.length)return;
    const buyers=new Set<string>();
    for(const source of sources){
      const evidence=readScopedCommercialBuyerExposureEvidence({businessId:binding.businessId,trialId,source},now);
      if(!evidence.complete || evidence.count!==evidence.buyerIds.length)return;
      for(const buyerId of evidence.buyerIds)buyers.add(buyerId);
    }
    return {buyerIdentityComplete:true,uniquePermittedExposures:buyers.size};
  }catch{return;}
}

export function ventureEvidence(now: number, growth = growthSnapshot()): VentureInput[] {
  const inputs: VentureInput[] = [];
  const service=serviceTrialFacts(now);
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
  const verified = commercialAccountingVerified(growth,now);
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
  for (const t of ventureTrials(now)) {
    if (retired.has("demand:"+t.id)) continue;
    if (!auditVersions.includes(t.offerVersion) || !demandChannels.includes(t.channel) || t.startedAt > now) continue;
    if(t.serviceId==="service-template")continue;
    const capability=services.find(s=>s.id===t.serviceId);
    const quotes=service.byTrial.get(t.id);
    if(t.serviceId){
      if(!capability || (quotes && quotes.serviceId!==t.serviceId) || t.offers || t.orders || balances.has(t.id))t.pending++;
      t.offers=quotes?.offers??0;
      t.orders=quotes?.orders??0;
      t.pending+=Number(quotes?.pending??false);
      if(!allowed.includes(t.serviceId))t.withdrawn=1;
    }else if(quotes || service.byTrial.has(t.id))t.pending++;
    const delivery=t.serviceId ? quotes : undefined;
    const b = t.serviceId ? (delivery && {net:delivery.contribution??0,count:delivery.orders,pending:delivery.pending}) : balances.get(t.id);
    const summary=delivery ? `Download attempts: ${delivery.attempts}. Orders transmitted: ${delivery.transmitted}. ` +
      `Customer acceptances on active payments: ${delivery.accepted}. Reversed payments: ${delivery.reversed}.` : "";
    const pending = !service.available || holds || unresolved.has(t.id) || !!t.pending || !!b?.pending || (b?.count ?? 0) !== t.orders;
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
    const buyerEvidence=buyerExposureForTrial(t.id,t.serviceId,now);
    inputs.push({
      key: "demand:" + t.id, name: (t.brand || capability?.name || t.focus || t.offerVersion + " audit") + " · " + t.channel + " #" + t.id,
      brief: (t.snapshot?play.offer+" Tone "+play.voice+". ":"")+"Evaluate the " + (capability?.name || t.offerVersion + " audit") + " through " + t.channel + ". "+step+" "+play.preparation[5],
      startedAt: t.startedAt, endedAt:ended, exposure: t.offers, pending, orders:t.orders, minutes:t.minutes, automatic:!!t.automatic,
      market:t.market,channel:t.channel,offerVersion:t.offerVersion,costCapMills:t.businessCeilingMills,timeLimitMinutes:t.timeLimitMinutes,
      buyerIdentityComplete:buyerEvidence?.buyerIdentityComplete,uniquePermittedExposures:buyerEvidence?.uniquePermittedExposures,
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
