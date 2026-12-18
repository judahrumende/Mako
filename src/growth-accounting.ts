import type Database from "better-sqlite3";
import { activeMandate } from "./operating-mandate.js";
import { expenseReads, payoutAllocation } from "./operating-expenses.js";
import { payoutLaunchTime } from "./launch-deadline.js";
import { growthCostFingerprint, netToolNanos, type growthCostSources } from "./growth-cost-sources.js";
import { convertedCents, providerAllocations, providerId, sourceHash } from "./provider-allocations.js";
import { activePaymentParameters, activePaymentRelation, activePayments } from "./payment-evidence.js";

export type GrowthAcceptance = {
  reference: string;
  customerId: string;
  kind: "audit" | "monitoring" | "product";
  period: string | null;
  evidence: string;
  acceptedAt: number;
  deliveryCostCents: number;
  gstCents?: number;
  taxEvidence?: string;
};

export type GrowthReconciliation = {
  evidence: string;
  cashExpensesCents: number;
  laborCents: number;
  holdsCents: number;
  otherCommitmentsCents: number;
  reconciledAt: number;
  sourceFingerprint: string;
  usdRateCents: number | null;
};
export type GrowthCostAllocation = {
  sourceId: string; target: string; category: "cash" | "labor"; amountCents: number; evidence: string;
};
type CostAssignment = Pick<GrowthCostAllocation, "sourceId" | "target" | "evidence">;

type WorkerCommitment = {
  jobId: string; agentId: string; reference: string; amountCents: number;
  actualCents: number; evidence: string | null; closedAt: number | null;
};
type ReleasedWorkerCommitment = Pick<WorkerCommitment, "jobId" | "agentId" | "reference" | "amountCents"> & { releasedAt: number };
type DeliveryBasis = { sourceId: string; reference: string; actualNanos: number; originalCents: number };

function deliveryFloors(history: GrowthAcceptance[], basis: DeliveryBasis[], costs: ReturnType<typeof growthCostSources> | null | undefined,
  review: GrowthReconciliation | undefined, workers: WorkerCommitment[], allocations: GrowthCostAllocation[]) {
  const floors = new Map(history.map(row => [row.reference, row.deliveryCostCents]));
  if (!costs || !review || !basis.length) return floors;
  const charges = providerAllocations(costs, review.usdRateCents, workers, new Set(floors.keys()));
  if (charges.ambiguous) return floors;
  const originals = new Map(basis.map(row => [row.sourceId, row]));
  const accepted = new Map(history.map(sale => [sale.reference, sale]));
  const totals = new Map<string, { original: number; current: number }>();
  const assigned = new Set(allocations.filter(charges.matches).map(row => row.sourceId));
  for (const { agent, charges: usage } of costs.usage) {
    for (const charge of usage) {
      const id = providerId(agent, charge.attemptId);
      const prior = originals.get(id);
      const current = charges.expected.get(id);
      if (!prior || prior.actualNanos !== charge.actualNanos || current?.target !== prior.reference ||
          current.amountCents === null || (!current.worker && current.amountCents && !assigned.has(id))) continue;
      const sale = accepted.get(prior.reference);
      const started = Date.parse(charge.startedAt);
      if (!sale || !Number.isFinite(started) || started > sale.acceptedAt) continue;
      const amounts = totals.get(prior.reference) ?? { original: 0, current: 0 };
      amounts.original += prior.originalCents;
      amounts.current += current.amountCents;
      totals.set(prior.reference, amounts);
    }
  }
  for (const [reference, { original, current }] of totals) {
    const floor = floors.get(reference);
    if (floor !== undefined && original <= floor) floors.set(reference, floor - original + current);
  }
  return floors;
}

type ModelCharges = ReturnType<typeof growthCostSources>["usage"][number]["charges"];

function modelTotals(charges: ModelCharges, rate: number | null) {
  let net = 0;
  let gross = 0;
  for (const charge of charges) {
    if (charge.costNanos === null || charge.actualNanos === null) return null;
    const amount = convertedCents(BigInt(charge.costNanos), rate);
    const original = convertedCents(BigInt(charge.actualNanos), rate);
    if (amount === null || original === null) return null;
    net += amount;
    gross += original;
  }
  return { net, gross };
}

function workerChargeFingerprint(charges: ModelCharges) {
  return sourceHash(JSON.stringify(charges.map(
    ({ attemptId, provider, startedAt, jobId, actualNanos }) => [attemptId, provider, startedAt, jobId, actualNanos])));
}

function workerSource({ attemptId, provider, startedAt, jobId }: ModelCharges[number]) {
  return sourceHash(JSON.stringify([attemptId, provider, startedAt, jobId]));
}

function priorWorkerEvidence(db: Database.Database, worker: WorkerCommitment, charges: ModelCharges,
  costs: ReturnType<typeof growthCostSources> | null | undefined, review: GrowthReconciliation | undefined,
  sql = (query: string) => query): { net: number | null; rejections: string[]; complete: boolean } | null | "conflict" {
  const prior = db.prepare<[string], {
    totalCents: number; rate: number | null; fleet: string | null; fingerprint: string | null; credits: string | null; sources: string | null;
  }>(sql(`
    SELECT totalCents, json_extract(review,'$.usdRateCents') AS rate, json_extract(review,'$.sourceFingerprint') AS fleet,
      json_extract(review,'$.workerFingerprint') AS fingerprint, json_extract(review,'$.credits') AS credits,
      json_extract(review,'$.workerSources') AS sources
    FROM worker_cost_adjustments WHERE jobId=? ORDER BY id DESC LIMIT 1
  `)).get(worker.jobId);
  if (!prior) return null;
  if (prior.totalCents !== worker.actualCents) return "conflict";
  if (prior.sources) {
    const sources: unknown = JSON.parse(prior.sources);
    if (!Array.isArray(sources) || !sources.length) return "conflict";
    const current = new Map(charges.map(charge => [workerSource(charge), charge]));
    const rejected = new Set(costs?.rejections.get(worker.agentId)?.map(workerSource));
    const rejections: string[] = [];
    const previous: ModelCharges = [];
    for (const { source, actualNanos, creditNanos, status } of sources) {
      const charge = current.get(source);
      if (status === "rejected" || (!charge && (status === "pending" || status === undefined))) {
        if (charge || actualNanos !== null || creditNanos !== 0 || !rejected.delete(source)) return "conflict";
        rejections.push(source);
        continue;
      }
      if (!charge || (actualNanos !== null && actualNanos !== charge.actualNanos) ||
          (creditNanos !== 0 && creditNanos !== charge.creditNanos)) return "conflict";
      current.delete(source);
      previous.push({ ...charge, costNanos: creditNanos === 0 ? charge.actualNanos : charge.costNanos });
    }
    return { net: modelTotals(previous, prior.rate)?.net ?? null, rejections, complete: current.size === 0 };
  }
  if (!prior.fingerprint) return prior.fleet === review?.sourceFingerprint
    ? { net: modelTotals(charges, prior.rate)?.net ?? null, rejections: [], complete: true } : null;
  const credits: unknown = prior.credits && JSON.parse(prior.credits);
  const matches = prior.fingerprint === workerChargeFingerprint(charges) ||
    prior.fingerprint === workerChargeFingerprint(charges.map(charge => ({ ...charge, actualNanos: null })));
  if (!matches || !Array.isArray(credits) || credits.length !== charges.length ||
      credits.some((credit, index) => credit !== 0 && credit !== charges[index].creditNanos)) {
    return "conflict";
  }
  const previous = charges.map((charge, index) => ({
    ...charge, costNanos: credits[index] === 0 ? charge.actualNanos : charge.costNanos,
  }));
  return { net: modelTotals(previous, prior.rate)?.net ?? null, rejections: [], complete: true };
}

function costsCovered(costs: ReturnType<typeof growthCostSources>, review: GrowthReconciliation | undefined, workers: WorkerCommitment[],
  db: Database.Database, sql: (query: string) => string) {
  const audCentsPerUsd = review?.usdRateCents ?? null;
  const workerCosts = new Map(workers.map(worker => [worker.agentId, worker]));
  let operating = convertedCents(netToolNanos(costs), audCentsPerUsd);
  if (operating === null) return false;
  for (const { agent, charges } of costs.usage) {
    const total = modelTotals(charges, audCentsPerUsd);
    if (!total) return false;
    const worker = workerCosts.get(agent);
    if (!worker) operating += total.net;
    else {
      const prior = priorWorkerEvidence(db, worker, charges, costs, review, sql);
      if (total.net !== worker.actualCents || prior === "conflict" ||
          (prior && !prior.complete)) return false;
      workerCosts.delete(agent);
    }
  }
  return operating <= (review?.cashExpensesCents ?? 0) &&
    [...workerCosts.values()].every(worker => priorWorkerEvidence(db, worker, [], costs, review, sql) !== "conflict");
}

export function growthWorkerCommitments(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='growth_worker_commitments'").get()) return [];
  return db.prepare<[], WorkerCommitment>("SELECT * FROM growth_worker_commitments ORDER BY agentId").all();
}

export function growthReleasedWorkerCommitments(db: Database.Database) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='growth_worker_releases'").get()) return [];
  return db.prepare<[], ReleasedWorkerCommitment>("SELECT * FROM growth_worker_releases ORDER BY jobId").all();
}

export function growthAccounting(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS growth_acceptances (
      reference TEXT PRIMARY KEY REFERENCES bank_receipts(reference),
      customerId TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('audit','monitoring','product')),
      period TEXT, evidence TEXT NOT NULL, acceptedAt INTEGER NOT NULL,
      deliveryCostCents INTEGER NOT NULL CHECK(deliveryCostCents >= 0)
    );
    CREATE TABLE IF NOT EXISTS growth_card_acceptances (
      reference TEXT PRIMARY KEY REFERENCES bank_card_allocations(reference),
      customerId TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('audit','monitoring','product')),
      period TEXT, evidence TEXT NOT NULL, acceptedAt INTEGER NOT NULL,
      deliveryCostCents INTEGER NOT NULL CHECK(deliveryCostCents >= 0)
    );
    CREATE TABLE IF NOT EXISTS growth_reconciliation (
      id INTEGER PRIMARY KEY CHECK(id=1), evidence TEXT NOT NULL,
      cashExpensesCents INTEGER NOT NULL, laborCents INTEGER NOT NULL,
      holdsCents INTEGER NOT NULL, otherCommitmentsCents INTEGER NOT NULL,
      reconciledAt INTEGER NOT NULL, sourceFingerprint TEXT NOT NULL, usdRateCents INTEGER
    );
    CREATE TABLE IF NOT EXISTS growth_worker_commitments (
      jobId TEXT PRIMARY KEY, agentId TEXT NOT NULL UNIQUE, reference TEXT NOT NULL UNIQUE,
      amountCents INTEGER NOT NULL, actualCents INTEGER NOT NULL DEFAULT 0, evidence TEXT, closedAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS worker_cost_changes (
      jobId TEXT NOT NULL, totalCents INTEGER NOT NULL, deltaCents INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(jobId,totalCents)
    );
    CREATE TABLE IF NOT EXISTS worker_cost_adjustments (
      id INTEGER PRIMARY KEY, jobId TEXT NOT NULL, totalCents INTEGER NOT NULL, deltaCents INTEGER NOT NULL,
      priorEvidence TEXT, evidence TEXT NOT NULL, review TEXT, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_worker_releases (
      jobId TEXT PRIMARY KEY, agentId TEXT NOT NULL, reference TEXT NOT NULL,
      amountCents INTEGER NOT NULL, releasedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_cost_allocations (
      sourceId TEXT PRIMARY KEY, target TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('cash','labor')),
      amountCents INTEGER NOT NULL CHECK(amountCents >= 0), evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_cost_assignments (
      sourceId TEXT PRIMARY KEY, target TEXT NOT NULL, evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_cost_corrections (
      sourceId TEXT NOT NULL, previousTarget TEXT NOT NULL, previousCents INTEGER NOT NULL,
      category TEXT NOT NULL, evidence TEXT NOT NULL, previousAssignment TEXT, previousReview TEXT NOT NULL,
      replacementReview TEXT NOT NULL, correctedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_delivery_basis (
      sourceId TEXT PRIMARY KEY, reference TEXT NOT NULL, actualNanos INTEGER NOT NULL,
      originalCents INTEGER NOT NULL, review TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_sale_tax (
      reference TEXT PRIMARY KEY, gstCents INTEGER NOT NULL CHECK(gstCents >= 0), evidence TEXT NOT NULL DEFAULT 'Pinned invoice tax treatment'
    );
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(growth_sale_tax)").all().some(column => column.name === "evidence")) {
    db.exec("ALTER TABLE growth_sale_tax ADD COLUMN evidence TEXT NOT NULL DEFAULT 'Pinned invoice tax treatment'");
  }
  return growthAccountingStore(db, growthAccountingReads(db));
}

export function growthAccountingReads(db: Database.Database, sql = (query: string) => query, paymentEvidenceAvailable = true) {
  const accepted = (now = Date.now()) => !paymentEvidenceAvailable ? [] : db.prepare<[ReturnType<typeof activePaymentParameters>], GrowthAcceptance & { amountCents: number }>(sql(`
    SELECT * FROM (
    WITH payments AS (${activePaymentRelation})
    SELECT a.*, p.amountCents, COALESCE(t.gstCents,0) AS gstCents FROM growth_acceptances a
    JOIN payments p ON p.reference=a.reference AND p.rail='bank'
    LEFT JOIN growth_sale_tax t ON t.reference=a.reference
    UNION ALL SELECT a.*, p.amountCents, COALESCE(t.gstCents,0) AS gstCents FROM growth_card_acceptances a
    JOIN payments p ON p.reference=a.reference AND p.rail='card'
    LEFT JOIN growth_sale_tax t ON t.reference=a.reference
    ) ORDER BY reference`)).all(activePaymentParameters(now));
  const reconciliation = () => db.prepare<[], GrowthReconciliation>(sql(`
    SELECT evidence,cashExpensesCents,laborCents,holdsCents,otherCommitmentsCents,reconciledAt,sourceFingerprint,usdRateCents
    FROM growth_reconciliation WHERE id=1`)).get();
  const allocations = () => growthWorkerCommitments(db);
  const acceptanceHistory = () => db.prepare<[], GrowthAcceptance>(sql(
    "SELECT * FROM growth_acceptances UNION ALL SELECT * FROM growth_card_acceptances")).all();
  const deliveryBasis = () => db.prepare("SELECT 1 FROM sqlite_schema WHERE name='growth_delivery_basis'").get()
    ? db.prepare<[], DeliveryBasis>("SELECT sourceId,reference,actualNanos,originalCents FROM growth_delivery_basis").all() : [];
  const costAllocations = () => db.prepare<[], GrowthCostAllocation>("SELECT * FROM growth_cost_allocations ORDER BY sourceId").all();
  function corrections() {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='growth_cost_corrections'").get()) return [];
    return db.prepare<[], { sourceId: string; previousTarget: string; previousCents: number; correctedAt: number }>(
      "SELECT sourceId,previousTarget,previousCents,correctedAt FROM growth_cost_corrections ORDER BY rowid").all();
  }
  function costSources() {
    const links = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='growth_cost_assignments'").get()
      ? db.prepare<[], CostAssignment>("SELECT * FROM growth_cost_assignments").all() : [];
    const targets = new Map(links.map(row => [row.sourceId, row.target]));
    return db.prepare<[], { sourceId: string; amountCents: number; category: GrowthCostAllocation["category"] }>(`
      SELECT 'purchase:' || id AS sourceId, actualCents AS amountCents, 'cash' AS category
        FROM purchase_requests WHERE status='paid'
      UNION ALL
      SELECT 'experiment:' || sourceId,amountCents,category FROM growth_cost_allocations WHERE target LIKE 'test:%'
      ORDER BY sourceId`).all().map(row => ({ ...row, target: targets.get(row.sourceId) ?? null }));
  }
  function capital(policy: {
    seedCents: number; reserveCents: number; reinvestPercent: number;
    revenueCents: number; committedCents: number; spentCents: number; availableCents: number;
  }, sourceFingerprint?: string | null, now = Date.now(), costs?: ReturnType<typeof growthCostSources> | null) {
    const sales = accepted(now);
    const review = reconciliation();
    const acceptedCents = sales.reduce((sum, sale) => sum + sale.amountCents, 0);
    const gstCents = sales.reduce((sum, sale) => sum + (sale.gstCents ?? 0), 0);
    const missingTax = db.prepare<[], { reference: string }>(sql(`SELECT reference FROM (
      SELECT reference FROM growth_acceptances UNION ALL SELECT reference FROM growth_card_acceptances
    ) WHERE reference NOT IN (SELECT reference FROM growth_sale_tax)`)).all().map(row => row.reference);
    const cardFeesCents = db.prepare<[], { cents: number }>(sql(`SELECT COALESCE(SUM(feeCents),0) AS cents
      FROM (SELECT feeCents FROM bank_card_allocations UNION ALL SELECT feeCents FROM bank_card_adjustments)`)).get()?.cents ?? 0;
    const workers = allocations();
    const expenseRecords = expenseReads(db);
    const expenseRows = expenseRecords.expenses();
    const refunded = new Set(expenseRecords.reversals().filter(row => row.at <= now).map(row => row.id));
    const operatingReservedCents = expenseRows.filter(row => row.status === "reserved").reduce((n, row) => n + row.audCents, 0);
    const operatingPaidCents = expenseRows.filter(row => row.status === "settled" && !refunded.has(row.id)).reduce((n, row) => n + row.audCents, 0);
    const seedExpenses = expenseRows.filter(row => row.funding === "seed" && !refunded.has(row.id) && (row.status === "reserved" || row.status === "settled"))
      .reduce((n, row) => n + row.audCents, 0);
    const seedPaid = expenseRows.filter(row => row.funding === "seed" && row.status === "settled" && !refunded.has(row.id)).reduce((n, row) => n + row.audCents, 0);
    const covered = sourceFingerprint !== null && (!costs || costsCovered(costs, review, workers, db, sql));
    const reconciled = Boolean(covered && !missingTax.length && review &&
      (sourceFingerprint === undefined || sourceFingerprint === review.sourceFingerprint) &&
      sales.every(sale => sale.acceptedAt <= review.reconciledAt));
    const basis = reconciled && costs ? deliveryBasis() : [];
    const deliveryCosts = deliveryFloors(acceptanceHistory(), basis, costs, review, workers, basis.length ? costAllocations() : []);
    const directCostCents = [...deliveryCosts.values()].reduce((sum, cents) => sum + cents, 0);
    const workerPaidCents = workers.reduce((sum, worker) => sum + worker.actualCents, 0);
    const workerReservedCents = workers.reduce((sum, worker) => sum +
      (worker.closedAt === null ? Math.max(0, worker.amountCents - worker.actualCents) : 0), 0);
    const operatingExpenseCents = Math.max(review?.cashExpensesCents ?? 0, directCostCents - policy.spentCents - workerPaidCents);
    const expenseCents = operatingExpenseCents + workerPaidCents;
    const laborCents = review?.laborCents ?? 0;
    const refundHoldsCents = db.prepare<[], number>(sql(`SELECT COALESCE(SUM(amountCents),0)
      FROM refund_claims WHERE state IN ('claimed','uncertain','disputed')`)).pluck().get() ?? 0;
    const holdsCents = (review?.holdsCents ?? 0) + refundHoldsCents;
    const otherCommitmentsCents = review?.otherCommitmentsCents ?? 0;
    const payoutState = expenseRecords.payoutState(now);
    const contributionCents = acceptedCents - gstCents - Math.max(directCostCents, expenseCents + policy.spentCents) - laborCents - cardFeesCents - seedPaid - payoutState.feeCents;
    const mandate = activeMandate();
    const protectedReserve = Math.max(policy.reserveCents, mandate?.terms.reserveAudCents ?? 0);
    const seedRiskCents = Math.max(0, policy.seedCents - protectedReserve);
    const cashAfterReserveCents = policy.seedCents + acceptedCents - gstCents - protectedReserve -
      policy.committedCents - expenseCents - holdsCents - otherCommitmentsCents - workerReservedCents - cardFeesCents - payoutState.feeCents;
    const unrestrictedCashCents = Math.max(0, cashAfterReserveCents);
    const reserveShortfallCents = Math.max(0, -cashAfterReserveCents);
    const share = Math.min(policy.reinvestPercent, mandate?.terms.growthPercent ?? policy.reinvestPercent);
    const verifiedPayoutCents = payoutState.confirmedCents;
    const outgoingPayoutCents = payoutState.outgoingCents + payoutState.legacyCents;
    const startedAt = payoutLaunchTime(db, now);
    const eligiblePayoutCents = Math.max(0, Math.min(
      contributionCents - holdsCents - otherCommitmentsCents - workerReservedCents -
        Math.max(0, policy.committedCents - policy.spentCents),
      cashAfterReserveCents - seedRiskCents));
    const payout = payoutAllocation({ startedAt, now, eligibleCents: eligiblePayoutCents,
      verifiedPayoutCents, growthPercent: share });
    const protectedPayout = Boolean(mandate) || expenseRows.length > 0 || outgoingPayoutCents > 0;
    const protectedOwnerCents = protectedPayout ? Math.max(0, payout.ownerCents - verifiedPayoutCents) : 0;
    const protectedExtraReserve = protectedPayout ? payout.reserveCents : 0;
    const growthAllocationCents = reconciled
      ? protectedPayout ? payout.growthCents : Math.floor(Math.max(0, contributionCents - holdsCents) * share / 100)
      : 0;
    const seedAfterOperatingCostsCents = Math.max(0, seedRiskCents - operatingExpenseCents - seedExpenses);
    const discretionaryCommittedCents = policy.committedCents + workerPaidCents + workerReservedCents;
    const unusedSeedCents = Math.max(0, seedAfterOperatingCostsCents - discretionaryCommittedCents);
    const growthCommittedCents = Math.max(0, discretionaryCommittedCents - seedAfterOperatingCostsCents) +
      operatingReservedCents + operatingPaidCents - seedExpenses;
    const remainingGrowthAllocationCents = growthAllocationCents - growthCommittedCents;
    const spendableCash = Math.max(0, unrestrictedCashCents - outgoingPayoutCents - operatingPaidCents -
      operatingReservedCents - protectedOwnerCents - protectedExtraReserve);
    const payoutBlocked = verifiedPayoutCents < payout.minimumCents || payoutState.pendingCents > 0 ||
      payoutState.restorationCents > 0 || payoutState.legacyCents > 0;
    const usableGrowth = protectedPayout && payoutBlocked ? 0 : remainingGrowthAllocationCents;
    const requiresReview = !covered || Boolean(missingTax.length) ||
      Boolean(sourceFingerprint?.startsWith("activity:") && !reconciled);
    return {
      acceptedCents, contributionCents, unrestrictedCashCents, growthAllocationCents, payout, verifiedPayoutCents,
      payoutState, payoutStartedAt: startedAt,
      outgoingPayoutCents, payoutFeeCents: payoutState.feeCents, payoutBlocked: protectedPayout && payoutBlocked,
      operatingReservedCents, operatingPaidCents, unusedSeedCents: unusedSeedCents,
      growthCommittedCents, reserveShortfallCents, operatingExpenseCents, workerPaidCents, workerReservedCents,
      availableCents: requiresReview ? 0 : Math.max(0, Math.min(policy.availableCents, spendableCash,
        unusedSeedCents + usableGrowth - otherCommitmentsCents)),
      growthAvailableCents: !reconciled || (protectedPayout && payoutBlocked) ? 0 : Math.max(0, Math.min(policy.availableCents, spendableCash,
        remainingGrowthAllocationCents - Math.max(0, otherCommitmentsCents - unusedSeedCents))),
      review, sales, reconciled, workers, cardFeesCents, gstCents, missingTax, deliveryCosts,
    };
  }
  return { capital, accepted, acceptanceHistory, reconciliation, allocations, costAllocations, costSources, corrections, deliveryBasis };
}

function growthAccountingStore(db: Database.Database, reads: ReturnType<typeof growthAccountingReads>) {
  const { reconciliation, costAllocations } = reads;
  function preserveDeliveryBasis(source: ReturnType<typeof growthCostSources>, previous: GrowthReconciliation) {
    if (!previous.usdRateCents) return;
    const workers = new Map(reads.allocations().map(row => [row.agentId, row]));
    const allocated = new Map(costAllocations().map(row => [row.sourceId, row]));
    const insert = db.prepare("INSERT INTO growth_delivery_basis VALUES (?,?,?,?,?) ON CONFLICT(sourceId) DO NOTHING");
    for (const { agent, charges } of source.usage) {
      const worker = workers.get(agent);
      if (worker && (!worker.evidence || modelTotals(charges, previous.usdRateCents)?.gross !== worker.actualCents)) continue;
      for (const charge of charges) {
        const id = providerId(agent, charge.attemptId);
        const reference = worker?.reference ?? charge.jobId;
        if (!reference || charge.actualNanos === null || Date.parse(charge.startedAt) > previous.reconciledAt) continue;
        const gross = convertedCents(BigInt(charge.actualNanos), previous.usdRateCents);
        const row = allocated.get(id);
        if (!gross || (!worker && (row?.target !== reference || row.category !== "cash" || row.amountCents !== gross))) continue;
        insert.run(id, reference, charge.actualNanos, gross, JSON.stringify(previous));
      }
    }
  }
  return {
    ...reads,
    workerHasAllowance(worker: WorkerCommitment) {
      const peak = db.prepare<[string], { cents: number | null }>(`
        SELECT MAX(MAX(totalCents, totalCents - deltaCents)) AS cents
        FROM worker_cost_adjustments WHERE jobId=?`).get(worker.jobId);
      const spent = Math.max(worker.actualCents, peak?.cents ?? 0);
      return worker.amountCents === 0 ? spent === 0 : spent < worker.amountCents;
    },
    workerCommitmentHistory: () => db.prepare<[], WorkerCommitment & { releasedAt: number | null }>(`
      SELECT jobId,agentId,reference,amountCents,actualCents,evidence,closedAt,NULL AS releasedAt FROM growth_worker_commitments
      UNION ALL
      SELECT jobId,agentId,reference,amountCents,0,NULL,releasedAt,releasedAt FROM growth_worker_releases
      ORDER BY agentId,jobId`).all(),
    resolveTax(reference: string, gstCents: number, evidence: string) {
      const sale = db.prepare<[string, string], { amountCents: number }>(`
        SELECT r.amountCents FROM growth_acceptances a JOIN bank_receipts r USING(reference) WHERE a.reference=?
        UNION ALL SELECT c.grossCents FROM growth_card_acceptances a JOIN bank_card_allocations c USING(reference) WHERE a.reference=?`).get(reference, reference);
      if (!sale || gstCents > sale.amountCents) throw new Error("Confirm GST against the original accepted invoice.");
      db.prepare("INSERT OR IGNORE INTO growth_sale_tax (reference,gstCents,evidence) VALUES (?,?,?)").run(reference, gstCents, evidence);
      if (db.prepare<[string], { gstCents: number }>("SELECT gstCents FROM growth_sale_tax WHERE reference=?").get(reference)?.gstCents !== gstCents) {
        throw new Error("This accepted invoice already has a different GST treatment.");
      }
    },
    assignCost(record: CostAssignment) {
      if (!reads.costSources().some(row => row.sourceId === record.sourceId)) throw new Error("Choose a paid purchase or acquisition expense.");
      db.prepare("INSERT INTO growth_cost_assignments VALUES (@sourceId,@target,@evidence) ON CONFLICT DO NOTHING").run(record);
      const existing = db.prepare<[string], CostAssignment>("SELECT * FROM growth_cost_assignments WHERE sourceId=?").get(record.sourceId);
      if (existing?.target !== record.target || existing.evidence !== record.evidence) throw new Error("This cost already has a different assignment.");
    },
    allocateCost(record: GrowthCostAllocation) {
      const review = reconciliation();
      if (!review) throw new Error("Reconcile actual costs before allocating them.");
      const existing = db.prepare<[string], GrowthCostAllocation>("SELECT * FROM growth_cost_allocations WHERE sourceId=?").get(record.sourceId);
      if (existing) {
        if (existing.target !== record.target || existing.category !== record.category || existing.amountCents !== record.amountCents ||
            existing.evidence !== record.evidence) throw new Error("This expense source already has a different allocation.");
        return;
      }
      const total = costAllocations().filter(row => row.category === record.category).reduce((sum, row) => sum + row.amountCents, 0);
      const limit = record.category === "cash" ? review.cashExpensesCents : review.laborCents;
      if (total + record.amountCents > limit) throw new Error("Allocations exceed the reconciled cost total.");
      db.prepare("INSERT INTO growth_cost_allocations VALUES (@sourceId,@target,@category,@amountCents,@evidence)").run(record);
    },
    accept(record: GrowthAcceptance & { gstCents: number }, now = Date.now(), historicalProduct = false) {
      // Recovery may replay a product acceptance committed before a later bank
      // reversal. Require the original receipt and its reversal chronology.
      const historical = historicalProduct && record.kind==="product"
        ? db.prepare<[string,number,number,number],{amountCents:number;rail:"bank"}>(`
            SELECT r.amountCents,'bank' AS rail FROM bank_receipts r
            JOIN bank_reversals v USING(reference)
            WHERE r.reference=? AND r.agent='chief-of-staff' AND r.receivedAt<=?
              AND r.confirmedAt<=? AND v.reversedAt>=?`)
          .get(record.reference,record.acceptedAt,record.acceptedAt,record.acceptedAt)
        : undefined;
      const payment = activePayments(db, now, { reference: record.reference })[0] ?? historical;
      if (!payment || !Number.isSafeInteger(record.gstCents) || record.gstCents < 0 || record.gstCents > payment.amountCents) {
        throw new Error("Accept only an active paid delivery with confirmed GST treatment.");
      }
      const table = payment.rail === "card" ? "growth_card_acceptances" : "growth_acceptances";
      db.prepare(`INSERT INTO ${table} VALUES
        (@reference,@customerId,@kind,@period,@evidence,@acceptedAt,@deliveryCostCents)
        ON CONFLICT(reference) DO NOTHING`).run(record);
      const existing = db.prepare<[string], GrowthAcceptance>(`SELECT * FROM ${table} WHERE reference=?`).get(record.reference);
      if (!existing || existing.customerId !== record.customerId || existing.kind !== record.kind ||
          existing.period !== record.period || existing.evidence !== record.evidence ||
          existing.deliveryCostCents !== record.deliveryCostCents) throw new Error("This delivery has different recorded acceptance evidence.");
      const gstCents = record.gstCents;
      db.prepare("INSERT OR IGNORE INTO growth_sale_tax (reference,gstCents,evidence) VALUES (?,?,?)")
        .run(record.reference, gstCents, record.taxEvidence ?? "Pinned invoice tax treatment");
      if (db.prepare<[string], { gstCents: number }>("SELECT gstCents FROM growth_sale_tax WHERE reference=?").get(record.reference)?.gstCents !== gstCents) {
        throw new Error("This accepted delivery has different pinned GST evidence.");
      }
    },
    reconcile(record: GrowthReconciliation, corrections: GrowthCostAllocation[] = [], source?: ReturnType<typeof growthCostSources>) {
      const previous = reconciliation();
      if (source && previous) preserveDeliveryBasis(source, previous);
      if (corrections.length) {
        if (!db.inTransaction || !previous) throw new Error("Reconcile corrections with the original review.");
        for (const row of corrections) {
          const assignment = db.prepare<[string], CostAssignment>("DELETE FROM growth_cost_assignments WHERE sourceId=? RETURNING *")
            .get(`experiment:${row.sourceId}`);
          db.prepare(`INSERT INTO growth_cost_corrections VALUES
            (@sourceId,@target,@amountCents,@category,@evidence,@assignment,@previous,@replacement,@at)`)
            .run({ ...row, assignment: assignment ? JSON.stringify(assignment) : null,
              previous: JSON.stringify(previous), replacement: JSON.stringify(record), at: record.reconciledAt });
          db.prepare("DELETE FROM growth_cost_allocations WHERE sourceId=?").run(row.sourceId);
        }
      }
      const attributed = costAllocations();
      if (attributed.filter(row => row.category === "cash").reduce((sum, row) => sum + row.amountCents, 0) > record.cashExpensesCents ||
          attributed.filter(row => row.category === "labor").reduce((sum, row) => sum + row.amountCents, 0) > record.laborCents) {
        throw new Error("Reconciliation cannot exclude already attributed actual costs.");
      }
      db.prepare(`INSERT OR REPLACE INTO growth_reconciliation VALUES
        (1,@evidence,@cashExpensesCents,@laborCents,@holdsCents,@otherCommitmentsCents,@reconciledAt,@sourceFingerprint,@usdRateCents)`).run(record);
    },
    reserveWorker(jobId: string, agentId: string, reference: string, amountCents: number) {
      const result = db.prepare(`INSERT INTO growth_worker_commitments (jobId,agentId,reference,amountCents)
        SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM growth_worker_releases WHERE jobId=?)`)
        .run(jobId, agentId, reference, amountCents, jobId);
      if (!result.changes) throw new Error("This Worker approval was retired.");
    },
    releaseUnpublishedWorker(jobId: string, releasedAt: number) {
      if (!db.inTransaction) throw new Error("Release unpublished Worker funding in the finance transaction.");
      const commitment = db.prepare<[string], Omit<ReleasedWorkerCommitment, "releasedAt">>(`
        DELETE FROM growth_worker_commitments WHERE jobId=? AND actualCents=0 AND evidence IS NULL AND closedAt IS NULL
        RETURNING jobId,agentId,reference,amountCents`).get(jobId);
      if (!commitment) throw new Error("No unused Worker commitment to release.");
      db.prepare(`INSERT INTO growth_worker_releases (jobId,agentId,reference,amountCents,releasedAt)
        VALUES (@jobId,@agentId,@reference,@amountCents,@releasedAt)`).run({ ...commitment, releasedAt });
    },
    releaseFailedWorker(jobId: string, agentId: string) {
      db.prepare(`DELETE FROM growth_worker_commitments
        WHERE jobId=? AND agentId=? AND actualCents=0 AND evidence IS NULL AND closedAt IS NULL`).run(jobId, agentId);
    },
    recordWorkerCost: db.transaction((agentId: string, actualCents: number, evidence: string, source?: ReturnType<typeof growthCostSources> | null) => {
      const worker = reads.allocations().find(row => row.agentId === agentId);
      if (!worker) throw new Error("Choose an existing Worker commitment.");
      const review = reconciliation();
      const charges = source?.usage.find(row => row.agent === agentId)?.charges;
      const prior = priorWorkerEvidence(db, worker, charges ?? [], source, review);
      if (prior === "conflict") throw new Error("Worker charge evidence changed.");
      const refreshEvidence = Boolean(worker.evidence && actualCents === worker.actualCents && prior && !prior.complete);
      if (worker.evidence && actualCents === worker.actualCents && !refreshEvidence) return;
      if (actualCents < worker.actualCents || charges?.some(row => row.creditNanos)) {
        if (!charges || !review?.usdRateCents || growthCostFingerprint(source) !== review.sourceFingerprint) {
          throw new Error("Reconcile the credited Worker charges first.");
        }
        const total = modelTotals(charges, review.usdRateCents);
        const basis = new Map(reads.deliveryBasis().map(row => [row.sourceId, row]));
        const original = charges.reduce((sum, charge) => {
          const prior = basis.get(providerId(agentId, charge.attemptId));
          return prior?.reference === worker.reference && prior.actualNanos === charge.actualNanos ? sum + prior.originalCents : sum;
        }, 0);
        if (!total || total.net !== actualCents) throw new Error("Use the confirmed net Worker cost.");
        if (actualCents < worker.actualCents) {
          if (worker.actualCents !== total.gross && worker.actualCents !== original && prior?.net !== worker.actualCents) {
            throw new Error("Use the confirmed net Worker cost.");
          }
        }
      }
      if (actualCents !== worker.actualCents || refreshEvidence) {
        const workerSources = (charges ?? []).map(charge => ({
          source: workerSource(charge), actualNanos: charge.actualNanos, creditNanos: charge.creditNanos, status: charge.status,
        }));
        for (const source of prior?.rejections ?? []) {
          workerSources.push({ source, actualNanos: null, creditNanos: 0, status: "rejected" });
        }
        const audit = workerSources.length ? { ...review, workerSources } : review;
        db.prepare(`INSERT INTO worker_cost_adjustments (jobId,totalCents,deltaCents,priorEvidence,evidence,review,at)
          VALUES (?,?,?,?,?,?,?)`).run(worker.jobId, actualCents, actualCents - worker.actualCents,
          worker.evidence, evidence, audit ? JSON.stringify(audit) : null, Date.now());
      }
      db.prepare("UPDATE growth_worker_commitments SET actualCents=?,evidence=? WHERE agentId=?")
        .run(actualCents, evidence, agentId);
    }).immediate,
    closeWorker(agentId: string) {
      db.prepare("UPDATE growth_worker_commitments SET closedAt=COALESCE(closedAt,?) WHERE agentId=?").run(Date.now(), agentId);
    },
  };
}
