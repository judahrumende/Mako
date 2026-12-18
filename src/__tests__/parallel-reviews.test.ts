import { expect, it } from "vitest";
import { parallelReviews } from "../commerce/parallel-reviews.js";
import type { VentureInput } from "../commerce/ventures.js";

function trial(i: number, changes: Partial<VentureInput> = {}): VentureInput {
  return { key: "demand:" + i, name: "Private buyer", brief: "Private terms", evidence: "Private response",
    exposure: 4, startedAt: 1, pending: false, completed: false, priority: 0, orders: 1, minutes: 30,
    netCents: 100 + i, ...changes };
}

it("processes 3,000 trials on overlapping worker threads and preserves alignment without buyer data", async () => {
  const inputs = Array.from({length:3000}, (_,i)=>trial(i));
  const batches: Array<{threadId:number;started:bigint;finished:bigint;count:number}> = [];
  const rows = await parallelReviews(inputs, batch => batches.push(batch));
  expect(new Set(batches.map(b => b.threadId)).size).toBeGreaterThan(1);
  expect(batches.length).toBeLessThanOrEqual(4);
  expect(batches.every(b => b.count > 0 && batches.every(other => other.started < b.finished))).toBe(true);
  expect(batches.reduce((sum, batch)=>sum + batch.count, 0)).toBe(3000);
  expect(rows.map(r=>r.key)).toEqual(inputs.map(i=>i.key));
  expect(rows.every((r,i)=>i===0 || r.priority>rows[i-1].priority)).toBe(true);
  expect(rows[0].recommendation).toContain("A$0.25 per offer, A$2.00 per hour");
  expect(rows.at(-1)?.recommendation).toContain("A$30.99 contribution");
  expect(JSON.stringify(rows)).not.toContain("Private");
});

it("prioritizes obligations, holds uncertain results and derives break-even pressure from verified costs", async () => {
  const inputs = [trial(1,{pending:true}), trial(2), trial(3,{netCents:null}),
    trial(4,{netCents:-501,orders:2}), trial(5,{netCents:0,stopped:true})];
  const rows=await parallelReviews(inputs);
  expect(rows.map(r=>r.priority)).toEqual(rows.map(r=>r.priority).sort((a,b)=>b-a));
  expect(rows[0].recommendation).toContain("Resolve outstanding work");
  expect(rows[2].recommendation).toContain("Reconcile");
  expect(rows[3].recommendation).toContain("A$2.51 per linked order");
  expect(rows[4].recommendation).toContain("Inconclusive");
  expect(await parallelReviews([inputs[1]])).toEqual([rows[1]]);
  expect(await parallelReviews([])).toEqual([]);
});

it("rejects invalid input and worker delivery failures without publishing partial results",async()=>{
  await expect(parallelReviews([trial(0),trial(0)])).rejects.toThrow("Duplicate");
  await expect(parallelReviews([trial(0,{netCents:NaN})])).rejects.toThrow("Invalid");
  await expect(parallelReviews([trial(0),trial(1)],()=>{throw Error("Interrupted");})).rejects.toThrow("Interrupted");
  expect(await parallelReviews([trial(0),trial(1)])).toHaveLength(2);
});
