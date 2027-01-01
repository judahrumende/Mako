import type Database from "better-sqlite3";
import {readSales} from "../sales-store.js";
import {readFinanceProjection} from "../manual-finance.js";
import {hasSqliteTable as has} from "./sqlite-table.js";
import {growthSnapshot} from "./growth-snapshot.js";
import {readCustomerPaymentLedger} from "./customer-payment-ledger.js";
import {serviceOrders} from "./service-orders.js";
import {perthStart, type BusinessEvidence} from "./business-performance-days.js";

type Scope = {businessId:string; openedAt:number; trials:number[]};
const sydneyCalendar = new Intl.DateTimeFormat("sv-SE", {timeZone:"Australia/Sydney"});
const DAY = 86_400_000;
function paymentWindow(payment:{paidAt:number;timePrecision:"instant"|"date"}) {
  if (!Number.isSafeInteger(payment.paidAt)) throw Error("Invalid payment date.");
  if (payment.timePrecision === "instant") return {start:payment.paidAt,end:payment.paidAt+1};
  if (payment.timePrecision !== "date") throw Error("Unknown payment time precision.");
  const date=Date.parse(sydneyCalendar.format(payment.paidAt)+"T00:00:00Z");
  const midnight=(utcDate:number)=>{
    const target=new Date(utcDate).toISOString().slice(0,10);
    let low=utcDate-DAY,high=utcDate;
    while(low<high){const mid=Math.floor((low+high)/2);if(sydneyCalendar.format(mid)<target)low=mid+1;else high=mid;}
    return low;
  };
  return {start:midnight(date),end:midnight(date+DAY)};
}
export function performanceScopes(db:Database.Database):Scope[] {
  const scopes = new Map<string,Scope>();
  if (has(db,"portfolio_admissions")) {
    for (const row of db.prepare<[],Omit<Scope,"trials"> & {trial:number}>(
      "SELECT businessId,openedAt,trial FROM portfolio_admissions WHERE openedAt IS NOT NULL").all()) {
      scopes.set(row.businessId,{businessId:row.businessId,openedAt:row.openedAt,trials:[row.trial]});
    }
  }
  if (has(db,"ventures")) {
    // Automatic experiments exist before qualification and funding. Their
    // original trial start is not an opening and cannot cause early closure.
    const candidates = readSales(sales=>{
      if (!sales.prepare("PRAGMA table_info(demand_experiments)").all()
        .some(column=>(column as {name:string}).name==="automatic")) return new Set<string>();
      return new Set(sales.prepare<[],{id:number}>("SELECT id FROM demand_experiments WHERE automatic=1")
        .all().map(r=>"demand:"+r.id));
    });
    for (const v of db.prepare<[],{id:string;key:string;startedAt:number;state:string}>(
      "SELECT id,key,startedAt,state FROM ventures").all()) {
      if (!scopes.has(v.id) && v.state !== "retired" && !candidates?.has(v.key)) {
        scopes.set(v.id,{businessId:v.id,openedAt:v.startedAt,trials:[]});
      }
      const trial = /^demand:(\d+)$/.exec(v.key);
      if (trial && !scopes.get(v.id)?.trials.includes(Number(trial[1]))) scopes.get(v.id)?.trials.push(Number(trial[1]));
    }
  }
  // Disabled historical trials still belong to the original Business.
  if (has(db,"discovery_trial_bindings")) {
    for (const r of db.prepare<[],{businessId:string;trialId:number}>(
      "SELECT businessId,trialId FROM discovery_trial_bindings").all()) {
      const scope = scopes.get(r.businessId);
      if (scope && !scope.trials.includes(r.trialId)) scope.trials.push(r.trialId);
    }
  }
  return [...scopes.values()];
}

function observations(now:number) {
  const growth = growthSnapshot();
  const finance = readFinanceProjection((_db,f)=>({
    accepted:f.growth.accepted(now),history:f.growth.acceptanceHistory(),fees:f.cardFeeHistory(),
    review:f.growth.reconciliation(),allocations:f.growth.costAllocations()
  }));
  const payments = readCustomerPaymentLedger(now);
  const orders = serviceOrders();
  return {growth,finance,payments,orders};
}

// A review can prove a zero day only when Finance positively reconciled the
// period. A portfolio total, a quote or a captured payment cannot do that.
export function businessPerformanceEvidence(scopes:Scope[], now:number):BusinessEvidence[] {
  const inputs:BusinessEvidence[] = scopes.filter(s=>s.openedAt<=now).map(({businessId,openedAt})=>
    ({businessId,openedAt,coveredUntil:0,events:[],gaps:[],availability:[]}));
  if (!inputs.length) return [];
  let data:ReturnType<typeof observations>;
  try { data = observations(now); } catch { return inputs; }
  const {growth,finance,payments,orders} = data;
  const sharedEvidence = growth.financial.sharedOrUnallocatedCents===0;
  const confirmed = growth.configured && growth.reconciled && growth.review && growth.review.reconciledAt<=now && sharedEvidence &&
    growth.financial.verifiedProfitCents!==null && !growth.unallocatedCash && !growth.unallocatedLabor &&
    !growth.unallocatedPurchases && !growth.missingTax.length &&
    JSON.stringify(growth.review)===JSON.stringify(finance.review) &&
    JSON.stringify(growth.costAllocations)===JSON.stringify(finance.allocations) &&
    finance.accepted.reduce((n,r)=>n+r.amountCents,0)===growth.acceptedCents;
  const owners = new Map<number,Set<string>>();
  const trials = new Map(scopes.map(s=>[s.businessId,s.trials]));
  for (const s of scopes) for (const id of s.trials) {
    const members = owners.get(id) ?? new Set<string>();
    members.add(s.businessId);
    owners.set(id,members);
  }
  const byReference = new Map(orders.map(o=>[o.reference,o.experimentId]));
  const conflicts = new Set<number>();
  for (const row of growth.economics) if (row.experimentId !== null) {
    const previous = byReference.get(row.reference);
    if (previous!==undefined && previous!==row.experimentId) {
      conflicts.add(previous);
      conflicts.add(row.experimentId);
    }
    byReference.set(row.reference,row.experimentId);
  }
  const ledger = new Map(payments.payments.map(p=>[p.reference,p]));
  const sales = new Map(finance.accepted.map(s=>[s.reference,s]));
  const fees = new Map(finance.fees.map(f=>[f.reference,f.feeCents]));
  for (const input of inputs) {
    const ids = trials.get(input.businessId)!;
    const gap = (id:string,reason:string,start=input.openedAt,end=now) => {
      if (start < end) input.gaps.push({id,reason,start,end});
    };
    if (confirmed) input.coveredUntil = growth.review!.reconciledAt;
    if (!sharedEvidence) gap("shared-expenses","Verify shared operating cost coverage.");
    if (finance.history.some(s=>!byReference.has(s.reference) && s.acceptedAt>=input.openedAt))
      gap("unattributed-sale","Identify the Business for each accepted sale.");
    if (!ids.length) gap("scope","Identify the Business order and expense records.");
    if (ids.some(id=>conflicts.has(id) || owners.get(id)!.size!==1)) gap("scope","Resolve conflicting Business ownership.");
    for (const cost of growth.costAllocations) {
      if (!cost.amountCents || cost.purpose==="shared") continue;
      const trial = /^test:(\d+)$/.exec(cost.target);
      if (trial && ids.includes(Number(trial[1]))) {
        const at=(cost as typeof cost & {incurredAt?:number}).incurredAt;
        if(at==null || !Number.isSafeInteger(at) || at<input.openedAt || at>input.coveredUntil)
          gap(cost.sourceId,"Confirm the acquisition expense date.");
        else input.events.push({id:"cost:"+cost.sourceId,kind:"direct",at,cents:-cost.amountCents});
      }
      else if (!trial && !byReference.has(cost.target)) gap(cost.sourceId,"Identify the Business for this expense.");
      else if (!trial && ids.includes(byReference.get(cost.target)!))
        gap(cost.sourceId,"Confirm the order expense date and amount.");
    }
    for (const worker of growth.workers) if (worker.releasedAt===null && worker.actualCents &&
      (!byReference.has(worker.reference) || (ids.includes(byReference.get(worker.reference)!) && !sales.has(worker.reference))))
      gap(worker.jobId,"Identify the date and Business for this worker cost.");
    for (const issue of payments.review) if (ids.includes(byReference.get(issue.reference)!))
      gap(issue.reference,"Reconcile conflicting payment evidence.");
    for (const order of orders) if (ids.includes(order.experimentId) &&
      (order.review || (order.accepted && !sales.has(order.reference) && !order.reversed)))
      gap(order.reference,"Reconcile order acceptance and settlement.");
    for (const sale of finance.history) {
      const ref = sale.reference;
      if (!ids.includes(byReference.get(ref)!)) continue;
      const accepted = sales.get(ref);
      const p = ledger.get(ref);
      const at = sale.acceptedAt;
      if (orders.some(o=>o.reference===ref) && !p) {
        gap(ref,"Verify the service payment against the accepted order.",at,at+1);
        continue;
      }
      // A fully unwound sale contributes no revenue or GST. Its delivery
      // costs and fees still belong to the original acceptance period.
      const reversed = !accepted && p && (p.state==="reversed" || p.state==="refunded") &&
        p.currency==="AUD" && p.cohort===String(byReference.get(ref)) && p.netCents===0 &&
        p.amountCents>0 && p.refundedCents+p.reversedCents===p.amountCents &&
        p.observedAt>=at && p.observedAt<=now && p.observedAt<=input.coveredUntil &&
        p.history.some(r=>r.state==="settled" && r.observedAt<=at && r.netCents===p.amountCents);
      if (!reversed && (!accepted || at>now || !Number.isSafeInteger(accepted.gstCents) ||
          (p && (p.currency!=="AUD" || p.state!=="settled" || p.netCents!==accepted.amountCents ||
            p.cohort!==String(byReference.get(ref)) || p.independentAt===null || p.independentAt>now)))) {
        gap(ref,"Reconcile refunded, reversed or incomplete acceptance.",at,at+1);
        continue;
      }
      if (p) {
        const interval = paymentWindow(p);
        // Profit is recognised on verified acceptance. Keep the full Sydney
        // statement date and flag only ambiguous boundary crossings.
        if (interval.start>at || interval.end>now+1 ||
            (interval.start<input.openedAt && interval.end>input.openedAt)) {
          gap(ref,"Confirm the payment instant across Perth dates.",Math.min(interval.start,at),Math.max(interval.end,at+1));
          continue;
        }
      }
      if (reversed && p) {
        input.events.push({id:"sale:"+ref,kind:"sale",at,sourceAt:p.paidAt,precision:p.timePrecision,cents:p.amountCents},
          {id:"refund:"+ref,kind:"refund",at,sourceAt:p.observedAt,cents:-p.amountCents});
      } else if (accepted) {
        input.events.push({id:"sale:"+ref,kind:"sale",at,sourceAt:p?.paidAt,precision:p?.timePrecision,cents:accepted.amountCents},
          {id:"tax:"+ref,kind:"tax",at,cents:-accepted.gstCents!});
      }
      const fee = fees.get(ref);
      if (p && p.feeCents!=null && p.feeCents!==fee && p.feeCents!==0)
        gap(ref,"Reconcile provider fees to the order.",at,at+1);
      input.events.push({id:"fee:"+ref,kind:"fee",at,cents:-(fee??0)});
      let delivery = 0;
      for (const cost of growth.costAllocations.filter(c=>c.target===ref)) {
        if (cost.category==="cash" && cost.purpose==="delivery") delivery+=cost.amountCents;
        input.events.push({id:"cost:"+cost.sourceId,kind:"direct",at,cents:-cost.amountCents});
      }
      for (const worker of growth.workers.filter(w=>w.reference===ref && w.releasedAt===null)) {
        delivery+=worker.actualCents;
        input.events.push({id:"worker:"+worker.jobId,kind:"direct",at,cents:-worker.actualCents});
      }
      if (sale.deliveryCostCents>delivery) input.events.push({id:"delivery:"+ref,kind:"direct",at,
        cents:delivery-sale.deliveryCostCents});
    }
  }
  return inputs;
}
