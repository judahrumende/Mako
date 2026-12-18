import { availableParallelism } from "node:os";
import { parentPort, threadId, Worker, workerData } from "node:worker_threads";
import type { VentureInput } from "./ventures.js";

type Metrics = Pick<VentureInput, "netCents" | "exposure" | "completed" | "pending" | "stopped" | "resolved">
  & { orders?: number; minutes?: number };
type Scored = { priority: number; recommendation: string };
type Review = Scored & { key: string };
type Batch = { threadId: number; count: number; started: bigint; finished: bigint };

const money = (cents: number) => "A$" + (cents / 100).toFixed(2);

// Rank private follow-up work only. The ledger and lifecycle guards own
// financial decisions, settlement, minimum evidence and retirement.
function score(input: Metrics): Scored {
  const { exposure, netCents, pending, completed, orders, minutes } = input;
  const result = (priority: number, recommendation: string) => ({ priority, recommendation });
  if (pending) return result(5, "Resolve outstanding work and quotes. Hold expansion and preserve customer commitments.");
  if (input.resolved) return result(0, "Archive the completed assignment. Its earnings belong to the original orders.");

  const reach = exposure + (exposure === 1 ? " distinct offer" : " distinct offers") + (orders === undefined ? "" : ", " + orders + (orders === 1 ? " linked order" : " linked orders")) +
    (minutes === undefined ? "" : ", " + minutes + (minutes === 1 ? " minute" : " minutes")) + ". ";
  if (netCents === null) return result(input.stopped ? 0 : 2,
    reach + "Reconcile acceptance, reversals and costs before comparing performance.");
  const perOffer = exposure ? netCents / exposure : 0;
  const rate = minutes ? netCents * 60 / minutes : 0;
  const economics = reach + money(netCents) + " contribution before shared costs" +
    (exposure ? ", " + money(perOffer) + " per offer" : "") +
    (minutes ? ", " + money(rate) + " per hour of recorded effort" : "") + ". ";

  if (netCents > 0) {
    // Bounded return signals keep positive trials below obligations. Missing
    // effort never increases a score. No projected receipts enter the ranking.
    const weight = (n: number) => n / (10000 + n);
    return result(3 + weight(netCents) + 0.5 * weight(perOffer) + 0.5 * weight(rate),
      economics + "Retain. Compare repeat demand at the same scope and acquisition effort.");
  }
  const loss = netCents < 0
    ? "Recover " + money(-netCents) + " to break even" +
      (orders ? " (" + money(Math.ceil(-netCents / orders)) + " per linked order, rounded up)" : "") +
      ". Check delivery effort and narrow scope before retesting."
    : orders ? "Check whether delivery costs consumed the entire margin." :
      "Test a different buyer need using the same offer and no new spending.";
  if (completed || input.stopped) return result(0, economics +
    (completed ? "Keep acquisition stopped. " + loss : "Inconclusive. Preserve the evidence without extending the test."));
  if (netCents < 0) return result(1, economics + loss);
  const remaining = Math.max(0, 10 - exposure);
  return result(2 + Math.min(exposure, 10) / 20, economics + (remaining
    ? remaining + (remaining === 1 ? " more distinct offer" : " more distinct offers") + " to reach the ten-offer review, subject to consent and existing limits."
    : "Check acceptance and unresolved replies before any further acquisition."));
}

// This module runs unchanged as Node 22 TypeScript in development and JS in dist.
// A worker sees numeric evidence and flags only, never the fleet or buyer text.
const role = "archipelago-local-trial-review";
if (parentPort && workerData?.role === role) {
  const port = parentPort;
  const started = process.hrtime.bigint();
  const scores: Scored[] = workerData.first.map(score);
  port.once("message", (rows: Metrics[]) => {
    for (const row of rows) scores.push(score(row));
    port.postMessage({ scores, batch: { threadId, count: scores.length, started, finished: process.hrtime.bigint() } });
  });
  port.postMessage("ready");
}

export async function parallelReviews(inputs: VentureInput[], observe?: (batch: Batch) => void): Promise<Review[]> {
  const keys = inputs.map(v => v.key);
  if (new Set(keys).size !== inputs.length) throw Error("Duplicate trial scope");
  const metrics = inputs.map(({ exposure, netCents, pending, stopped, resolved, completed, orders, minutes }) => {
    if (![exposure, orders ?? 0, minutes ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !(netCents === null || Number.isSafeInteger(netCents))) throw Error("Invalid trial measurements");
    return { exposure, netCents, pending, stopped, resolved, completed, orders, minutes };
  });
  if (metrics.length < 2) return metrics.map((row, i) => ({ key: keys[i], ...score(row) }));

  const size = Math.min(4, Math.max(2, availableParallelism()), metrics.length);
  const workers: Worker[] = [];
  const lanes = Array.from({ length: size }, (_, lane) => {
    const start = Math.floor(lane * metrics.length / size);
    const end = Math.floor((lane + 1) * metrics.length / size);
    const split = Math.floor((start + end) / 2);
    return { first: metrics.slice(start, split), second: metrics.slice(split, end), count: end - start };
  });
  let ready = 0;
  try {
    const batches = await Promise.all(lanes.map(lane =>
      new Promise<Scored[]>((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { role, first: lane.first }, env: {}, execArgv: [] });
        workers.push(worker);
        worker.once("error", reject);
        worker.once("exit", () => reject(Error("Review worker exited before reporting")));
        worker.on("message", message => {
          try {
            if (message === "ready") {
              // Synchronize at the midpoint so no lane finishes before every
              // lane has started. A failed lane aborts the entire ranking.
              if (++ready === size) workers.forEach((w, i) => w.postMessage(lanes[i].second));
              return;
            }
            if (message.batch.threadId !== worker.threadId || message.scores.length !== lane.count)
              throw Error("Incomplete review batch");
            observe?.(message.batch);
            resolve(message.scores);
          } catch (error) { reject(error); }
        });
      })
    ));
    return batches.flat().map((row, i) => ({ key: keys[i], ...row }));
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}
