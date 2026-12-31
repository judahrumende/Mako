import fs from "node:fs";
import Database from "better-sqlite3";
import { createOrderStore, type OrderJobs, type ReportDelivery } from "../../orders.js";

const [mode, home, orderDb, orderId, reportArtifact] = process.argv.slice(2);
const ledgerPath = `${home}/artifact-provider-fixture.json`;
const ledger = fs.existsSync(ledgerPath)
  ? JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as { invocations: unknown[]; effects: Array<{ idempotencyKey: string; recipient: string; artifact: string; receipt: string }> }
  : { invocations: [], effects: [] };
const jobs: OrderJobs = {
  enqueue: key => key,
  get: id => ({ state: "succeeded", output: reportArtifact }),
};
const db = new Database(orderDb);
const orders = createOrderStore(db, "fixture-agent", jobs);
const connector: ReportDelivery = {
  id: "fixture-idempotent-mailbox",
  mode: "idempotent",
  async deliver(input) {
    ledger.invocations.push({ ...input });
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
    const existing = ledger.effects.find(effect => effect.idempotencyKey === input.idempotencyKey);
    if (existing) {
      if (existing.recipient !== input.recipient || existing.artifact !== input.artifact) throw Error("Fixture key payload conflict");
      return { receipt: existing.receipt };
    }
    const effect = { ...input, receipt: "fixture-artifact-receipt-1" };
    ledger.effects.push(effect);
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
    if (mode === "send-and-crash") process.kill(process.pid, "SIGKILL");
    return { receipt: effect.receipt };
  },
};

try {
  const result = await orders.deliver(orderId, connector);
  process.stdout.write(`${result.state}\n`);
} catch (error) {
  process.stdout.write(`blocked:${error instanceof Error ? error.message : String(error)}\n`);
} finally {
  db.close();
}
