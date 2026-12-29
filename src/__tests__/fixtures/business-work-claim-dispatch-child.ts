import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchBusinessWork, startBusinessWork, beginBusinessEffect, confirmBusinessEffect, completeBusinessWork } from "../../commerce/work-claims.ts";

const [agent, home] = process.argv.slice(2);
if (!agent || !home) throw new Error("Agent and fixture home are required.");
const business = "method-9-plan-1-v1";
writeFileSync(join(home, `ready-${agent}`), "ready");
const until = Date.now() + 15_000;
while (!existsSync(join(home, "go"))) {
  if (Date.now() > until) throw new Error(`Fixture start barrier timed out for ${agent}.`);
  await delay(10);
}

const claim = dispatchBusinessWork(business, agent, 1000);
if (claim) {
  assert.equal(startBusinessWork(agent, claim.jobId, 1001).kind, "started");
  const effect = beginBusinessEffect(claim, 1002);
  appendFileSync(join(home, "provider-receipts"), effect + "\n");
  confirmBusinessEffect(claim, "fixture-receipt", 1003);
  completeBusinessWork(claim, "verified", 1004);
}
writeFileSync(join(home, `result-${agent}`), JSON.stringify(claim?.jobId ?? null));
