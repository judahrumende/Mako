import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { launchDeadline, ownerClock, type OwnerReceipt } from "./owner-clock.js";
import { practiceAllocation } from "./allocation-policy.js";

export interface OrderEvidence {
  id: string;
  businessId: string;
  totalCents: number;
  settledCents: number;
  costCents: number | null;
  accepted: boolean;
  stages: { reference: string; amountCents: number; creditId: string | null; reversed: boolean; released: boolean }[];
}
interface Mandate {
  fundsCents: number;
  spentCents: number;
  reservedCents: number;
  protectedCents: number;
}
interface Position { orders: OrderEvidence[]; mandate: Mandate }
export interface Statement {
  id: string;
  orderId: string;
  credits: string[];
  at: number;
  cents: number;
  currency: string;
  destination: string;
}
type RecordRow = OwnerReceipt & { orderId:string; proof:string };
const creditKey = (value:string) => value.trim().toUpperCase();
const hash = (credits:string[]) => createHash("sha256").update(JSON.stringify(credits.map(creditKey).sort())).digest("hex");
const amount = (n:number) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid cents");
  return n;
};
function eligible(o:OrderEvidence) {
  return o.accepted && o.settledCents === o.totalCents && o.totalCents > 0 &&
    o.stages.length > 0 && o.stages.every(s => s.creditId?.trim() && s.released && !s.reversed) &&
    o.stages.reduce((n,s)=>n+amount(s.amountCents),0) === o.totalCents;
}

// Statements are supplied by a separate adapter. The dashboard may select an
// evidence ID, never set the amount, destination, time or list of bank credits.
export function portfolioFinance(db:Database.Database, position:()=>Position, statement:(id:string)=>Statement|undefined,
  destination:string, time=Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pf_profit(at INTEGER PRIMARY KEY, cents INTEGER);
    CREATE TABLE IF NOT EXISTS pf_calendar(singleton INTEGER PRIMARY KEY CHECK(singleton=1), created INTEGER, launch INTEGER);
    CREATE TABLE IF NOT EXISTS pf_receipt(id TEXT PRIMARY KEY,orderId TEXT NOT NULL,proof TEXT NOT NULL,cents INTEGER,at INTEGER,reversedAt INTEGER);
    CREATE TABLE IF NOT EXISTS pf_credit(key TEXT PRIMARY KEY,receipt TEXT NOT NULL);
  `);
  // Earlier rehearsal stores allowed only one statement per order. Preserve
  // the original evidence while allowing later releases of protected funds.
  db.transaction(()=>{
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='pf_receipt'").pluck().get();
    if (typeof schema === "string" && schema.includes("orderId TEXT UNIQUE")) db.exec(`
      ALTER TABLE pf_receipt RENAME TO pf_original_receipt;
      CREATE TABLE pf_receipt(id TEXT PRIMARY KEY,orderId TEXT NOT NULL,proof TEXT NOT NULL,cents INTEGER,at INTEGER,reversedAt INTEGER);
      INSERT INTO pf_receipt SELECT * FROM pf_original_receipt;
      DROP TABLE pf_original_receipt;
    `);
  }).immediate();
  db.prepare("INSERT OR IGNORE INTO pf_calendar VALUES(1,?,NULL)").run(time());
  const calendar = () => db.prepare<[],{created:number;launch:number|null}>("SELECT * FROM pf_calendar").get()!;
  const launch = db.transaction((checks:{seller:boolean;payment:boolean;delivery:boolean})=>{
    if (checks.seller !== true || checks.payment !== true || checks.delivery !== true) throw new Error("Launch checks incomplete");
    db.prepare("UPDATE pf_calendar SET launch=? WHERE launch IS NULL").run(time());
    return calendar().launch;
  }).immediate;
  function calculate() {
    const now = time();
    const {created,launch} = calendar();
    const {orders,mandate:m} = position();
    // A bank credit cannot increase revenue or spending capacity twice,
    // even before its first Owner statement is submitted.
    const seen = new Set<string>();
    const ids = new Set<string>();
    for (const order of orders) {
      if (ids.has(order.id)) throw new Error("Duplicate order");
      ids.add(order.id);
      const settled = order.stages.reduce((sum, stage) => {
        if (stage.creditId === null) return sum;
        const key = creditKey(stage.creditId);
        if (!key || seen.has(key)) throw new Error("Duplicate or invalid credit");
        seen.add(key);
        return stage.reversed ? sum : sum + amount(stage.amountCents);
      },0);
      if (amount(settled)!==order.settledCents || settled>amount(order.totalCents))
        throw new Error("Settlement evidence mismatch");
    }
    const entries = db.prepare<[],RecordRow>("SELECT * FROM pf_receipt ORDER BY at,id").all();
    for (const row of entries) {
      if (row.reversedAt != null) continue;
      const order = orders.find(o=>o.id===row.orderId);
      if (!order) throw new Error("Order evidence missing");
      if (order.stages.some(s=>s.reversed)) {
        db.prepare("UPDATE pf_receipt SET reversedAt=? WHERE id=? AND reversedAt IS NULL").run(now,row.id);
        row.reversedAt = now;
      } else if (!eligible(order) || hash(order.stages.map(s=>s.creditId!)) !== row.proof) {
        throw new Error("Review changed receipt evidence");
      }
    }
    const receipts = entries.map(row=>({...row,reversedAt:row.reversedAt ?? undefined}));
    const clock = ownerClock(launch,now,receipts);
    const revenueCents = amount(orders.reduce((sum,o)=>sum+amount(o.settledCents),0));
    const costsCents = orders.some(o=>o.costCents===null) ? null :
      amount(orders.reduce((sum,o)=>sum+amount(o.costCents!),amount(m.spentCents)));
    const profitCents = costsCents === null ? null : revenueCents-costsCents;
    const pendingCents = orders.filter(o=>!eligible(o)).reduce((sum,o)=>sum+o.settledCents,0);
    // The separate profit goal counts fulfilled earnings. Preserve the
    // last observed value at the deadline even if a later order is reversed.
    const earned = profitCents===null ? null : profitCents-pendingCents;
    const deadline = launch===null ? null : launchDeadline(launch,3);
    const targetCents=10_000_000;
    const priorProfit=db.prepare<[],{cents:number|null}>("SELECT cents FROM pf_profit ORDER BY at DESC LIMIT 1").get();
    if(launch!==null && priorProfit?.cents!==earned) {
      db.prepare("INSERT OR REPLACE INTO pf_profit(at,cents) VALUES(?,?)").run(now,earned);
    }
    const finalProfit=deadline!==null && now>deadline ?
      db.prepare<[number],{cents:number|null}>("SELECT cents FROM pf_profit WHERE at<=? ORDER BY at DESC LIMIT 1").get(deadline)?.cents : null;
    const profitGoal={deadline,targetCents,earnedCents:earned,
      gapAtDeadlineCents:finalProfit==null?null:Math.max(0,targetCents-finalProfit)};
    const exposure = amount(m.reservedCents) + Math.max(0,amount(m.protectedCents)-amount(m.fundsCents));
    const netCents = profitCents===null ? 0 : Math.max(0,profitCents-pendingCents-exposure);
    // Practice uses a fixed illustrative split, isolated from live saved policy.
    const allocation = practiceAllocation({netCents,paidCents:clock.paidCents,targetCents:clock.targetCents,
      remainingMinimumCents:clock.remainingCents});
    const growthCents = allocation.growthCents;
    const reserveCents = clock.remainingCents ? 0 : allocation.protectedCents;
    const payableCents = allocation.payableCents;
    return {created,launch,now,clock,profitGoal,receipts,revenueCents,costsCents,profitCents,pendingCents,payableCents,
      allocationPolicy:"practice-50-30-20" as const,growthCents,reserveCents,shortfallCents:Math.max(0,clock.paidCents-netCents), orders};
  }
  const snapshot = db.transaction(calculate).immediate;
  const verify = db.transaction((id:string)=>{
    const state = calculate();
    const proof = statement(id);
    if (!proof || !id.trim() || id.trim()!==id || proof.id!==id || proof.destination!==destination || !destination ||
      proof.currency!=="AUD" || !Number.isSafeInteger(proof.at) || state.launch===null ||
      proof.at<state.launch || proof.at>state.now || amount(proof.cents)===0) throw new Error("Unverified Owner statement");
    const prior = state.receipts.find(r=>r.id===id);
    const signature = hash(proof.credits);
    if (prior) {
      if (prior.proof!==signature || prior.cents!==proof.cents || prior.orderId!==proof.orderId || prior.at!==proof.at)
        throw new Error("Conflicting statement");
      return state;
    }
    const order = state.orders.find(o=>o.id===proof.orderId);
    const slices = state.receipts.filter(r=>r.orderId===proof.orderId);
    const attributed = slices.reduce((sum,r)=>sum+r.cents,0);
    if (!order || !eligible(order) || order.costCents===null || order.totalCents-order.costCents-attributed<proof.cents ||
        slices.some(r=>r.proof!==signature || r.reversedAt!==undefined) ||
        proof.cents>state.payableCents || signature!==hash(order.stages.map(s=>s.creditId!))) throw new Error("Receipt cannot be attributed to available earnings");
    for (const key of proof.credits.map(creditKey)) {
      const first = db.prepare("SELECT receipt FROM pf_credit WHERE key=?").pluck().get(key);
      if (first === undefined && !slices.length) db.prepare("INSERT INTO pf_credit VALUES(?,?)").run(key,id);
      else if (!slices.some(r=>r.id===first)) throw new Error("Credit already attributed");
    }
    db.prepare("INSERT INTO pf_receipt VALUES(?,?,?,?,?,NULL)").run(id,order.id,signature,proof.cents,proof.at);
    return calculate();
  }).immediate;
  return {launch,snapshot,verify};
}
