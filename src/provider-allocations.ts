import { createHash } from "node:crypto";
import type { GrowthCostAllocation } from "./growth-accounting.js";
import { netToolNanos, type growthCostSources } from "./growth-cost-sources.js";
import { readSales } from "./sales-store.js";

type Source = ReturnType<typeof growthCostSources>;
type Charge = { amountCents: number | null; target: string | null; worker: boolean };

export function sourceHash(sourceId: string) {
  return createHash("sha256").update(sourceId).digest("hex");
}

export function providerId(agent: string, attemptId: string) {
  return `PROVIDER:${agent}:${attemptId}`.toUpperCase();
}

export function separateExpense(sourceId: string) {
  return !/^(PURCHASE|EXPERIMENT|WORKER|CARD|CARD-FEE|REVERSAL|REFUND|CREDIT):/i.test(sourceId);
}

export function convertedCents(nanos: bigint, rate: number | null) {
  if (!nanos) return 0;
  if (!rate || rate < 0 || nanos < 0n) return null;
  return Number((nanos * BigInt(rate) + 999_999_999n) / 1_000_000_000n);
}

export function providerAllocations(source: Source, rate: number | null,
  workers: { agentId: string; reference: string }[], references: Set<string>) {
  const funded = new Map(workers.map(worker => [worker.agentId, worker.reference]));
  const jobs = source.usage.some(row => row.charges.some(charge => charge.jobId)) && readSales(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='demand_job_links'").get()) return [];
    return db.prepare<[], { jobId: string; experimentId: number }>("SELECT jobId,experimentId FROM demand_job_links").all();
  });
  const tests = new Map((jobs || []).map(job => [job.jobId, `test:${job.experimentId}`]));
  const expected = new Map<string, Charge>();
  let ambiguous = false;
  for (const { agent, charges } of source.usage) {
    const worker = funded.get(agent);
    for (const { attemptId, jobId, costNanos } of charges) {
      const id = providerId(agent, attemptId);
      const order = jobId && references.has(jobId) ? jobId : null;
      const test = jobId ? tests.get(jobId) : null;
      if (expected.has(id) || (test && (worker || order)) || (worker && order && worker !== order)) ambiguous = true;
      expected.set(id, { amountCents: costNanos === null ? null : convertedCents(BigInt(costNanos), rate),
        target: worker ?? order ?? test ?? "shared", worker: Boolean(worker) });
    }
  }
  if (source.reportedMills || source.statementMills) {
    expected.set("PROVIDER:TOOLS", { amountCents: convertedCents(netToolNanos(source), rate), target: null, worker: false });
  }
  function matches(row: GrowthCostAllocation) {
    const charge = expected.get(row.sourceId);
    return !ambiguous && charge && !charge.worker && row.category === "cash" &&
      (!charge.target || charge.target === row.target) && row.amountCents === charge.amountCents;
  }
  function complete(rows: GrowthCostAllocation[]) {
    const allocated = new Set(rows.map(row => row.sourceId));
    return !ambiguous && rows.every(row => separateExpense(row.sourceId) && (!/^provider:/i.test(row.sourceId) || matches(row))) &&
      [...expected].every(([id, charge]) => charge.worker || charge.amountCents === 0 || allocated.has(id));
  }
  return { expected, matches, complete, ambiguous };
}
