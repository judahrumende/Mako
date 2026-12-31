import type Database from "better-sqlite3";
import { cents, readFinanceDatabase, withFinanceDatabase } from "../manual-finance.js";
import { growthAccountingReads } from "../growth-accounting.js";
import { growthCostFingerprint, growthCostSources } from "../growth-cost-sources.js";
import { verifiedGrowthProfit } from "./verified-growth-profit.js";
import { activePayments } from "../payment-evidence.js";
import { launchDeadline, ownerClock, type OwnerReceipt } from "./owner-clock.js";
import { allocateSurplus } from "./allocation-policy.js";

type Confirmation = { reference: string; statementId: string; cents: number; confirmed: boolean };
type Row = OwnerReceipt & { reference: string; deposit: string; currentDeposit: string; reversal: number | null };
type Budget = { seedCents: number; reserveCents: number; reinvestPercent: number };

export function projectOwnerProgress(db: Database.Database, launch: number | null, now: number) {
  const payments = activePayments(db, now);
  const revenueCents = payments.reduce((sum,p) => sum + p.amountCents, 0);
  if (!Number.isSafeInteger(revenueCents) || payments.some(p => p.receivedAt > now)) throw Error("Invalid settlement records");
  const policy = db.prepare<[], Budget>("SELECT seedCents,reserveCents,reinvestPercent FROM purchase_budget WHERE id=1").get();
  const pending = db.prepare<[], { spent: number; approved: number }>(`
    SELECT coalesce(sum(actualCents),0) spent,
      coalesce(sum(CASE WHEN status='approved' THEN amountCents ELSE 0 END),0) approved
    FROM purchase_requests`).get()!;
  const costs = growthCostSources();
  const fingerprint = growthCostFingerprint(costs);
  const growth=growthAccountingReads(db);
  const capital = growth.capital({
    ...(policy ?? {seedCents:0,reserveCents:1000,reinvestPercent:0}),
    revenueCents, spentCents:pending.spent, committedCents:pending.spent + pending.approved, availableCents:0,
  }, fingerprint, now);
  const review = capital.review;
  const profitCents = verifiedGrowthProfit(capital,growth,costs,pending.spent,now);
  const history = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='owner_earnings'").get()
    ? db.prepare<[],Row>(`SELECT e.statementId id, e.reference, e.cents, e.at, e.deposit,
      v.reversedAt reversal, r.statementId currentDeposit FROM owner_earnings e
      LEFT JOIN bank_receipts r USING(reference) LEFT JOIN bank_reversals v USING(reference)`).all() : [];
  const receipts = history.map(row => {
    const sale = capital.sales.find(s => s.reference === row.reference);
    if (row.deposit !== row.currentDeposit || (!sale && row.reversal === null)) {
      throw Error("Owner evidence requires review");
    }
    return {id:row.id, at:row.at, cents:row.cents, reversedAt:row.reversal ?? undefined};
  });
  const clock = ownerClock(launch, now, receipts);
  // Confirmations are observations only. Protect both outstanding liabilities and
  // the existing approved reinvestment envelope before attributing net earnings.
  const workerHold = capital.workers.reduce((sum,w) =>
    sum + (w.closedAt === null ? Math.max(0,w.amountCents - w.actualCents) : 0), 0);
  const net = policy && profitCents !== null && review && launch !== null && launch <= now
    ? Math.max(0, Math.min(capital.unrestrictedCashCents,
        profitCents - pending.approved - workerHold - review.holdsCents - review.otherCommitmentsCents))
    : 0;
  // The legacy budget saves a growth percentage only. No additional Owner
  // share has been approved, so the remaining surplus stays protected.
  const allocation = allocateSurplus({netCents:net,paidCents:clock.paidCents,targetCents:clock.targetCents,
    remainingMinimumCents:clock.remainingCents,growthPercent:policy?.reinvestPercent ?? 0,
    growthCeilingCents:Math.max(0,capital.growthAllocationCents)});
  // A card batch, pre-launch sale or pending customer payment is never a
  // candidate for this direct-credit workflow, even if it improved cash flow.
  const direct = new Set(payments.filter(payment=>payment.rail==="bank" &&
    launch!==null && payment.receivedAt>=launch).map(payment=>payment.reference));
  const attributable = capital.sales.reduce((sum,sale) => {
    if (!direct.has(sale.reference) || launch===null || sale.acceptedAt<launch) return sum;
    const prior = history.filter(row=>row.reference===sale.reference).reduce((n,row)=>n+row.cents,0);
    return sum + Math.max(0,sale.amountCents - sale.deliveryCostCents - (sale.gstCents ?? 0) - prior);
  },0);
  const payableCents = Math.max(0,Math.min(attributable,allocation.payableCents));
  if (![payableCents,profitCents ?? 0].every(Number.isSafeInteger)) throw Error("Invalid accounts");
  return {clock, revenueCents, profitCents, payableCents, history, capital, fingerprint, allocation, costs};
}

export function ownerProgress(launch: number | null, now = Date.now()) {
  // Persisted mandate data can be malformed or outside JavaScript's date range.
  // Keep read-only dashboard status available while treating that launch as absent.
  let safeLaunch = Number.isSafeInteger(launch) && launch! >= 0 && Number.isFinite(new Date(launch!).getTime())
    ? launch : null;
  const clockDeadlines=[0,1,3,6,12];
  const representable=safeLaunch===null || clockDeadlines.every(months=>{
    const deadline=launchDeadline(safeLaunch!,months);
    return Number.isSafeInteger(deadline) && Number.isFinite(new Date(deadline).getTime());
  });
  if(!representable){
    safeLaunch=null;
  }
  const profitDeadline = safeLaunch === null ? null : launchDeadline(safeLaunch,3);
  const fallback = { clock: ownerClock(safeLaunch,now,[]), revenueCents:null, profitCents:null, payableCents:0 };
  function read() {
    try {
      const state = readFinanceDatabase(db => projectOwnerProgress(db,safeLaunch,now));
      if (state) return state;
    } catch { /* Unavailable financial records cannot justify spending or recovery. */ }
  }
  const state = read();
  const { clock, revenueCents, profitCents, payableCents } = state ?? fallback;
  return { clock, revenueCents, profitCents, payableCents, paidCents:clock.paidCents, available:!!state,
    recovery:!!state && (clock.status==="recovery" || clock.status==="missed"),
    profitDeadline, profitTargetCents:10_000_000, allocationPolicy:"saved-growth-share" as const,
    allocation:state?.allocation ?? null };
}

// Owner-only confirmation of earnings already accessible via a direct deposit.
// Never sends money or modifies a budget, customer payment or release authority.
export function recordOwnerReceipt(launch:number, input:Confirmation, now=Date.now()) {
  if (!Number.isSafeInteger(launch) || launch < 0 || launch > now || input.confirmed !== true ||
      typeof input.reference !== "string" || typeof input.statementId !== "string") throw Error("Owner confirmation required");
  const amount = cents(input.cents);
  const id = input.statementId.trim().toUpperCase();
  if (!/^[A-Z0-9._-]{1,128}$/.test(id)) throw Error("Separate Owner statement required");
  withFinanceDatabase(db => db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS owner_earnings (
      statementId TEXT PRIMARY KEY, reference TEXT NOT NULL REFERENCES bank_receipts(reference),
      deposit TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), at INTEGER NOT NULL)`);
    const state = projectOwnerProgress(db,launch,now);
    const prior = state.history.find(r=>r.id===id);
    if (prior) {
      if (prior.reference!==input.reference || prior.cents!==amount) throw Error("Conflicting evidence");
      return;
    }
    const sale = state.capital.sales.find(s=>s.reference===input.reference);
    const deposit = db.prepare<[string],{statementId:string;receivedAt:number;confirmedAt:number}>(
      "SELECT statementId,receivedAt,confirmedAt FROM bank_receipts WHERE reference=?").get(input.reference);
    const attributed = state.history.filter(r=>r.reference===input.reference).reduce((sum,r)=>sum+r.cents,0);
    if (!sale || !deposit || !activePayments(db,now,{reference:input.reference}).some(p=>p.rail==="bank") || sale.acceptedAt < launch || deposit.receivedAt < launch || deposit.confirmedAt > now ||
        amount > state.payableCents || amount + attributed > sale.amountCents - sale.deliveryCostCents - (sale.gstCents ?? 0) ||
        id===input.reference.toUpperCase() ||
        db.prepare("SELECT 1 FROM bank_receipts WHERE statementId=? UNION ALL SELECT 1 FROM bank_card_adjustments WHERE statementId=?").get(id,id) ||
        !state.fingerprint || state.fingerprint!==growthCostFingerprint()) throw Error("Check accepted direct payment, net earnings and independent statement");
    db.prepare("INSERT INTO owner_earnings VALUES(?,?,?,?,?)").run(id,input.reference,deposit.statementId,amount,now);
  }).immediate());
  return ownerProgress(launch,now);
}
