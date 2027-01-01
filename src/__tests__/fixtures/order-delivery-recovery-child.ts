import fs from "node:fs";
import Database from "better-sqlite3";
import { createOrderStore, type OrderJobs, type ReportDelivery } from "../../orders.js";
import { fleetDirectory } from "../../local-config.js";
import { withFleetLock } from "../../dispatch-lock.js";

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
      if (mode === "restart-locked-held") {
        process.stdout.write("remote-call-started\n");
        let released = false;
        for (let attempt = 0; attempt < 500; attempt++) {
          if (fs.existsSync(`${home}/release-delivery-recovery.fixture`)) {
            released = true;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        if (!released) throw new Error("The fixture release barrier did not open.");
      }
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
  const deliver = () => orders.deliver(orderId, connector);
  if (mode === "restart-locked") process.stdout.write("lock-attempt-started\n");
  const result = mode.startsWith("restart-locked")
    ? await withFleetLock(fleetDirectory(), "reports", deliver)
    : await deliver();
  process.stdout.write(`${result?.state ?? "busy"}\n`);
} catch (error) {
  process.stdout.write(`blocked:${error instanceof Error ? error.message : String(error)}\n`);
} finally {
  db.close();
}
