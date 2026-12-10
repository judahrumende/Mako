import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const skillDirectory = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(skillDirectory, "../../..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "report-order-pay-gate-mutation-"));
const guard = 'if (paymentStates().get(order.invoiceId) !== "paid") throw new Error("Confirm the bank payment before queuing.");';
const brokenGuard = 'if (false) throw new Error("Confirm the bank payment before queuing.");';
const testPath = "src/__tests__/report-order-pay-gate.test.ts";

try {
  for (const entry of ["src", "package.json", "tsconfig.json", "vitest.config.ts"]) {
    fs.cpSync(path.join(repository, entry), path.join(scratch, entry), { recursive: true });
  }
  fs.symlinkSync(path.join(repository, "node_modules"), path.join(scratch, "node_modules"), "dir");

  const orderFile = path.join(scratch, "src/orders.ts");
  const source = fs.readFileSync(orderFile, "utf8");
  assert.equal(source.split(guard).length - 1, 1, "Expected exactly one queue payment guard in src/orders.ts.");
  fs.writeFileSync(orderFile, source.replace(guard, brokenGuard));

  const vitest = path.join(repository, "node_modules/.bin/vitest");
  const result = spawnSync(vitest, ["run", "--no-cache", testPath], {
    cwd: scratch,
    encoding: "utf8",
    env: process.env,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.notEqual(result.status, 0, "The generated trace check passed with the payment guard removed.");
  assert.match(output, /never enqueues an unpaid, short-paid, or reversed report/);
  assert.match(output, /expected false to be true/i);
  console.log("Mutation detected: the generated traces observed an enqueue without an active exact payment.");
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}

const restored = spawnSync(path.join(repository, "node_modules/.bin/vitest"), [
  "run", "--no-cache", testPath,
], { cwd: repository, encoding: "utf8", env: process.env });
if (restored.status !== 0) {
  process.stderr.write(restored.stdout ?? "");
  process.stderr.write(restored.stderr ?? "");
  throw new Error("The untouched repository check did not pass after the scratch mutation was removed.");
}
console.log("Restored source passes the bounded payment-gate check.");
