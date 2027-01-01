// Perth has observed UTC+8 year-round throughout Mako's operating lifetime.
export const DAY = 86_400_000;
const OFFSET = 8 * 3_600_000;
export const WEEKLY_TARGET_CENTS = 70_000;
export const perthStart = (at:number) => Math.floor((at + OFFSET) / DAY) * DAY - OFFSET;
export const perthDate = (at:number) => new Date(at + OFFSET).toISOString().slice(0, 10);
export const firstFullDay = (openedAt:number) => perthStart(openedAt + DAY - 1);

export type PerformanceEvent = {
  id:string; at:number; cents:number; kind:"sale"|"refund"|"direct"|"shared"|"fee"|"tax";
  sourceAt?:number; precision?:"date"|"instant"; version?:number;
};
export type PerformanceGap = {id:string; start:number; end:number; reason:string};
export type AvailabilityEvidence = {
  id:string; start:number; end:number; kind:"technical"|"uncertain"|"available";
  independent:boolean;
};
export type BusinessEvidence = {
  businessId:string; openedAt:number; coveredUntil:number; events:PerformanceEvent[];
  gaps:PerformanceGap[]; availability:AvailabilityEvidence[];
};
type Recovery = {failedOn:string; dueOn:string; reason:string; intervention:string};
export type PerformanceDay = {
  businessId:string; openedAt:number; day:string; state:"observing"|"retained"|"improving"|"closed"|"unresolved";
  reason:string; netCents:number|null; weeklyNetCents:number|null; tradingDays:number;
  coverage:"complete"|"outage"|"unresolved"; recovery:Recovery|null; acceptsNewOrders:boolean;
  window:string[]; events:PerformanceEvent[]; availability:AvailabilityEvidence[]; gaps:PerformanceGap[];
};

function validTime(at:number) {
  return Number.isSafeInteger(at) && at >= 0 && at < 8.64e15 - DAY * 2;
}

// Replay from the original opening. A missing day must be resolved before a
// later window can establish whether a recovery deadline was already running.
export function evaluateBusinessDays(input:BusinessEvidence, now:number):PerformanceDay[] {
  if (!input.businessId || !validTime(now) || !validTime(input.openedAt) || input.openedAt > now ||
      !validTime(input.coveredUntil)) throw Error("Invalid Business review clock.");
  const gaps = [...input.gaps];
  const ids = new Map<string,PerformanceEvent>();
  const events = new Map<number,PerformanceEvent[]>();
  for (const e of input.events) {
    const prior = ids.get(e.id);
    if (!e.id || !validTime(e.at) || !Number.isSafeInteger(e.cents) ||
        (e.kind === "sale" ? e.cents < 0 : e.cents > 0) ||
        (prior && JSON.stringify(prior) !== JSON.stringify(e))) {
      gaps.push({id:e.id, start:input.openedAt, end:now, reason:"Conflicting financial evidence."});
      continue;
    }
    if (prior) continue;
    ids.set(e.id,e);
    const start = perthStart(e.at);
    const list = events.get(start) ?? [];
    list.push(e);
    events.set(start,list);
  }
  for (const entry of [...input.availability,...gaps]) {
    if (!validTime(entry.start) || !validTime(entry.end) || entry.end <= entry.start) {
      throw Error("Invalid Business evidence interval.");
    }
  }
  const result:PerformanceDay[] = [];
  const window: {day:string; cents:number}[] = [];
  let recovery:Recovery|null = null;
  let blocked:string|null = null;
  let closed = false;
  let tradingDays = 0;
  const byId = (a:{id:string},b:{id:string}) => a.id.localeCompare(b.id);
  for (let start = firstFullDay(input.openedAt); start < perthStart(now); start += DAY) {
    const end = start + DAY;
    const day = perthDate(start);
    const overlaps = (r:{start:number;end:number}) => r.start < end && r.end > start;
    const availability = input.availability.filter(overlaps).sort(byId);
    const issues = gaps.filter(overlaps).map(g=>({...g,start:Math.max(g.start,start),end:Math.min(g.end,end)})).sort(byId);
    if (input.coveredUntil < end) issues.push({id:"finance",start,end,reason:"Reconcile costs through this day."});
    const outage = availability.some(r => r.independent && r.id && r.kind === "technical" &&
      r.start <= start && r.end >= end);
    if (availability.some(r => r.kind === "uncertain" || (outage && r.kind === "available" && r.independent))) {
      issues.push({id:"availability",start,end,reason:"Reconcile conflicting or missing availability evidence."});
    }
    const daily = (events.get(start) ?? []).sort(byId);
    const sum = daily.reduce((n,e) => n + BigInt(e.cents),0n);
    if (!Number.isSafeInteger(Number(sum))) issues.push({id:"amount",start,end,reason:"Verify financial totals."});
    const netCents = issues.length ? null : Number(sum);
    if (!outage) {
      tradingDays++;
      window.push({day,cents:netCents ?? 0});
      if (window.length > 7) window.shift();
    } else if (recovery && !closed && day <= recovery.dueOn) {
      recovery = {...(recovery as Recovery),dueOn:perthDate(Date.parse(recovery.dueOn+"T00:00:00+08:00")+DAY)};
    }
    if (issues.length) blocked ??= day+" · "+issues[0].reason;
    const total = Number(window.reduce((n,r)=>n+BigInt(r.cents),0n));
    if (!Number.isSafeInteger(total)) blocked ??= day+" · Verify weekly totals.";
    const weeklyNetCents = blocked || window.length < 7 ? null : total;
    let state:PerformanceDay["state"] = "observing";
    let reason = "Awaiting seven complete Perth trading days.";
    if (!closed && blocked) {
      state = "unresolved";
      reason = blocked;
    } else if (!closed && weeklyNetCents !== null && !outage) {
      if (recovery && day >= recovery.dueOn) {
        if (weeklyNetCents < WEEKLY_TARGET_CENTS) closed = true;
        else recovery = null;
      } else if (!recovery && weeklyNetCents < WEEKLY_TARGET_CENTS) {
        recovery = {failedOn:day,dueOn:perthDate(start + 7 * DAY),
          reason:"Seven-day net profit below A$700.",
          intervention:"Review demand and delivery costs. Test a permitted change within existing loss limits."};
      }
    }
    if (closed) {
      state = "closed";
      reason = "Recovery below A$700. Stop new orders and continue existing obligations.";
    } else if (!blocked && recovery) {
      state = "improving";
      reason = recovery.reason;
    } else if (!blocked && weeklyNetCents !== null) {
      state = "retained";
      reason = "Seven-day net profit reached A$700.";
    }
    result.push({businessId:input.businessId,openedAt:input.openedAt,day,state,reason,netCents,weeklyNetCents,
      tradingDays,coverage:issues.length?"unresolved":outage?"outage":"complete",recovery,
      acceptsNewOrders:!closed,window:window.map(r=>r.day),events:daily,availability,gaps:issues});
  }
  return result;
}
