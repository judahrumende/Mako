import type Database from "better-sqlite3";
import { allocateSurplus } from "./commerce/allocation-policy.js";
import { livePayoutRequirement } from "./commerce/live-allocation.js";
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
  purpose?: "acquisition" | "delivery" | "support" | "shared" | null;
};

function allocationPurpose(row:GrowthCostAllocation):NonNullable<GrowthCostAllocation["purpose"]>|null {
  return row.purpose ?? (/^test:[1-9]\d*$/.test(row.target)?"acquisition":null);
}

type WorkerCommitment = {
  jobId: string; agentId: string; reference: string; amountCents: number;
  actualCents: number; evidence: string | null; closedAt: number | null;
};
type ReleasedWorkerCommitment = Pick<WorkerCommitment, "jobId" | "agentId" | "reference" | "amountCents"> & { releasedAt: number };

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
    CREATE TABLE IF NOT EXISTS growth_worker_releases (
      jobId TEXT PRIMARY KEY, agentId TEXT NOT NULL, reference TEXT NOT NULL,
      amountCents INTEGER NOT NULL, releasedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_cost_allocations (
      sourceId TEXT PRIMARY KEY, target TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('cash','labor')),
      amountCents INTEGER NOT NULL CHECK(amountCents >= 0), evidence TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS growth_sale_tax (
      reference TEXT PRIMARY KEY, gstCents INTEGER NOT NULL CHECK(gstCents >= 0), evidence TEXT NOT NULL DEFAULT 'Pinned invoice tax treatment'
    );
  `);
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(growth_sale_tax)").all().some(column => column.name === "evidence")) {
    db.exec("ALTER TABLE growth_sale_tax ADD COLUMN evidence TEXT NOT NULL DEFAULT 'Pinned invoice tax treatment'");
  }
  if (!db.prepare<[], { name: string }>("PRAGMA table_info(growth_cost_allocations)").all().some(column => column.name === "purpose")) {
    db.exec("ALTER TABLE growth_cost_allocations ADD COLUMN purpose TEXT CHECK(purpose IN ('acquisition','delivery','support','shared'))");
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
  const costAllocations = () => db.prepare<[], GrowthCostAllocation>(sql("SELECT * FROM growth_cost_allocations ORDER BY sourceId"))
    .all().map(row=>({...row,purpose:allocationPurpose(row)}));
  const acceptanceHistory = () => db.prepare<[], GrowthAcceptance>(sql("SELECT * FROM growth_acceptances UNION ALL SELECT * FROM growth_card_acceptances")).all();
  const workerCommitmentHistory = () => db.prepare<[], WorkerCommitment & {releasedAt:number|null}>(sql(`
    SELECT jobId,agentId,reference,amountCents,actualCents,evidence,closedAt,NULL AS releasedAt FROM growth_worker_commitments
    UNION ALL SELECT jobId,agentId,reference,amountCents,0,NULL,releasedAt,releasedAt FROM growth_worker_releases
    ORDER BY agentId,jobId`)).all();
  function capital(policy: {
    seedCents: number; reserveCents: number; reinvestPercent: number;
    revenueCents: number; committedCents: number; spentCents: number; availableCents: number;
  }, sourceFingerprint?: string | null, now = Date.now()) {
    const sales = accepted(now);
    const review = reconciliation();
    const acceptedCents = sales.reduce((sum, sale) => sum + sale.amountCents, 0);
    const gstCents = sales.reduce((sum, sale) => sum + (sale.gstCents ?? 0), 0);
    const missingTax = db.prepare<[], { reference: string }>(sql(`SELECT reference FROM (
      SELECT reference FROM growth_acceptances UNION ALL SELECT reference FROM growth_card_acceptances
    ) WHERE reference NOT IN (SELECT reference FROM growth_sale_tax)`)).all().map(row => row.reference);
    const directCostCents = db.prepare<[], { cents: number }>(sql(`SELECT COALESCE(SUM(deliveryCostCents),0) AS cents
      FROM (SELECT deliveryCostCents FROM growth_acceptances UNION ALL SELECT deliveryCostCents FROM growth_card_acceptances)`)).get()?.cents ?? 0;
    const cardFeesCents = db.prepare<[], { cents: number }>(sql(`SELECT COALESCE(SUM(feeCents),0) AS cents
      FROM (SELECT feeCents FROM bank_card_allocations UNION ALL SELECT feeCents FROM bank_card_adjustments)`)).get()?.cents ?? 0;
    const workers = allocations();
    const workerPaidCents = workers.reduce((sum, worker) => sum + worker.actualCents, 0);
    const workerReservedCents = workers.reduce((sum, worker) => sum +
      (worker.closedAt === null ? Math.max(0, worker.amountCents - worker.actualCents) : 0), 0);
    const operatingExpenseCents = Math.max(review?.cashExpensesCents ?? 0, directCostCents - policy.spentCents - workerPaidCents);
    const expenseCents = operatingExpenseCents + workerPaidCents;
    const laborCents = review?.laborCents ?? 0;
    const holdsCents = review?.holdsCents ?? 0;
    const otherCommitmentsCents = review?.otherCommitmentsCents ?? 0;
    const contributionCents = acceptedCents - gstCents - Math.max(directCostCents, expenseCents + policy.spentCents) - laborCents - cardFeesCents;
    const seedRiskCents = Math.max(0, policy.seedCents - policy.reserveCents);
    const cashAfterReserveCents = policy.seedCents + acceptedCents - gstCents - policy.reserveCents -
      policy.committedCents - expenseCents - holdsCents - otherCommitmentsCents - workerReservedCents - cardFeesCents;
    const unrestrictedCashCents = Math.max(0, cashAfterReserveCents);
    const reserveShortfallCents = Math.max(0, -cashAfterReserveCents);
    const reconciled = Boolean(!missingTax.length && review && sourceFingerprint !== null &&
      (sourceFingerprint === undefined || sourceFingerprint === review.sourceFingerprint) &&
      sales.every(sale => sale.acceptedAt <= review.reconciledAt));
    const legacyGrowthCeiling = reconciled
      ? Math.floor(Math.max(0, contributionCents - holdsCents) * policy.reinvestPercent / 100)
      : 0;
    let growthAllocationCents = legacyGrowthCeiling;
    if (reconciled) {
      try {
        const clock = livePayoutRequirement(db,now);
        if (clock) {
          // Count only earnings after obligations and any reserve not covered
          // by saved capital. Retain the existing saved growth ceiling.
          const netCents = Math.max(0,contributionCents-holdsCents-otherCommitmentsCents-
            Math.max(0,policy.reserveCents-policy.seedCents));
          growthAllocationCents = allocateSurplus({netCents,paidCents:clock.paidCents,
            targetCents:clock.targetCents,remainingMinimumCents:clock.remainingCents,
            growthPercent:policy.reinvestPercent,growthCeilingCents:legacyGrowthCeiling}).growthCents;
        }
      } catch {
        // Missing or inconsistent payout evidence cannot authorize growth.
        growthAllocationCents = 0;
      }
    }
    const seedAfterOperatingCostsCents = Math.max(0, seedRiskCents - operatingExpenseCents);
    const discretionaryCommittedCents = policy.committedCents + workerPaidCents + workerReservedCents;
    const unusedSeedCents = Math.max(0, seedAfterOperatingCostsCents - discretionaryCommittedCents);
    const growthCommittedCents = Math.max(0, discretionaryCommittedCents - seedAfterOperatingCostsCents);
    const remainingGrowthAllocationCents = growthAllocationCents - growthCommittedCents;
    const requiresReview = Boolean(missingTax.length) || sourceFingerprint === null ||
      Boolean(sourceFingerprint?.startsWith("activity:") && !reconciled);
    return {
      acceptedCents, contributionCents, unrestrictedCashCents, growthAllocationCents,
      growthCommittedCents, reserveShortfallCents,
      availableCents: requiresReview ? 0 : Math.max(0, Math.min(policy.availableCents, unrestrictedCashCents,
        unusedSeedCents + remainingGrowthAllocationCents - otherCommitmentsCents)),
      growthAvailableCents: Math.max(0, Math.min(policy.availableCents, unrestrictedCashCents,
        remainingGrowthAllocationCents - Math.max(0, otherCommitmentsCents - unusedSeedCents))),
      review, sales, reconciled, workers, cardFeesCents, gstCents, missingTax,
    };
  }
  return { capital, accepted, reconciliation, allocations, costAllocations, acceptanceHistory, workerCommitmentHistory };
}

function growthAccountingStore(db: Database.Database, reads: ReturnType<typeof growthAccountingReads>) {
  const { reconciliation, costAllocations } = reads;
  return {
    ...reads,
    workerCommitmentHistory: () => db.prepare<[], WorkerCommitment & { releasedAt: number | null }>(`
      SELECT jobId,agentId,reference,amountCents,actualCents,evidence,closedAt,NULL AS releasedAt FROM growth_worker_commitments
      UNION ALL
      SELECT jobId,agentId,reference,amountCents,0,NULL,releasedAt,releasedAt FROM growth_worker_releases
      ORDER BY agentId,jobId`).all(),
    acceptanceHistory: () => db.prepare<[], GrowthAcceptance>("SELECT * FROM growth_acceptances UNION ALL SELECT * FROM growth_card_acceptances").all(),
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
    allocateCost(record: GrowthCostAllocation) {
      const existing = db.prepare<[string], GrowthCostAllocation>("SELECT * FROM growth_cost_allocations WHERE sourceId=?").get(record.sourceId);
      const purpose=record.purpose??(existing?allocationPurpose(existing):
        record.target==="shared"?"shared":/^test:[1-9]\d*$/.test(record.target)?"acquisition":null);
      if ((purpose!==null && !["acquisition","delivery","support","shared"].includes(purpose)) ||
          (purpose==="shared" && record.target!=="shared") ||
          (record.target==="shared" && purpose!=="shared") ||
          (purpose==="acquisition" && !/^test:[1-9]\d*$/.test(record.target)) ||
          ((purpose==="delivery" || purpose==="support") && (record.target.startsWith("test:") || record.target==="shared")) ||
          !Number.isSafeInteger(record.amountCents) || record.amountCents<0) {
        throw new Error("Choose a valid cost purpose and target.");
      }
      const review = reconciliation();
      if (!review) throw new Error("Reconcile actual costs before allocating them.");
      if (existing) {
        const priorPurpose=allocationPurpose(existing);
        if (existing.target !== record.target || existing.category !== record.category || existing.amountCents !== record.amountCents ||
            existing.evidence !== record.evidence || (priorPurpose!==null && priorPurpose!==purpose)) {
          throw new Error("This expense source already has a different allocation.");
        }
        if (priorPurpose===null && purpose!==null) {
          db.prepare("UPDATE growth_cost_allocations SET purpose=? WHERE sourceId=?").run(purpose,record.sourceId);
        }
        return;
      }
      const total = costAllocations().filter(row => row.category === record.category).reduce((sum, row) => sum + row.amountCents, 0);
      const limit = record.category === "cash" ? review.cashExpensesCents : review.laborCents;
      if (total + record.amountCents > limit) throw new Error("Allocations exceed the reconciled cost total.");
      db.prepare(`INSERT INTO growth_cost_allocations (sourceId,target,category,amountCents,evidence,purpose)
        VALUES (@sourceId,@target,@category,@amountCents,@evidence,@purpose)`).run({...record,purpose});
    },
    accept(record: GrowthAcceptance & { gstCents: number }, now = Date.now()) {
      const payment = activePayments(db, now, { reference: record.reference })[0];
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
    reconcile(record: GrowthReconciliation) {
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
    recordWorkerCost: db.transaction((agentId: string, actualCents: number, evidence: string) => {
      db.prepare(`INSERT INTO worker_cost_changes
        SELECT jobId, ?, ? - actualCents, ? FROM growth_worker_commitments WHERE agentId=? AND actualCents<?`)
        .run(actualCents, actualCents, Date.now(), agentId, actualCents);
      const result = db.prepare("UPDATE growth_worker_commitments SET actualCents=?,evidence=? WHERE agentId=? AND actualCents<=?")
        .run(actualCents, evidence, agentId, actualCents);
      if (!result.changes) throw new Error("Enter cumulative confirmed worker costs for an existing commitment.");
    }).immediate,
    closeWorker(agentId: string) {
      db.prepare("UPDATE growth_worker_commitments SET closedAt=COALESCE(closedAt,?) WHERE agentId=?").run(Date.now(), agentId);
    },
  };
}
