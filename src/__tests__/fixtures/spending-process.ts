import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { withSalesLock } from "../../dispatch-lock.js";
import { agentDirectory, fleetDirectory } from "../../fleet-paths.js";
import { createOpenRouter, OPENROUTER_MODEL } from "../../inference/openrouter.js";
import { searchBusiness } from "../../integrations/business-sales.js";
import { createDatabase } from "../../state/database.js";
import { JobStore } from "../../state/jobs.js";
import { spendingTools } from "./spending-tools.js";

const id = process.argv[2];
if (!process.send || !process.env.ARCHIPELAGO_HOME) throw new Error("Disposable fixture required");

async function ready() {
  process.send?.("ready");
  await once(process, "message");
}

async function modelJob() {
  const dir = agentDirectory(id);
  mkdirSync(dir, { recursive: true });
  const db = createDatabase(path.join(dir, "state.db"));
  try {
    const jobId = new JobStore(db.raw).enqueue("Review fixture.");
    const inference = createOpenRouter({ db: db.raw, jobId, apiKey: "fixture", dailyLimitNanos: 1_000_000_000,
      lifetimeLimitNanos: 1_000_000_000, requestCeilingNanos: 8_000_000, transport: async () => {
        process.send?.("generation");
        return Response.json({ id, model: OPENROUTER_MODEL, usage: { prompt_tokens: 40, completion_tokens: 5, cost: 0.008 },
          choices: [{ message: { content: "Done." }, finish_reason: "stop" }] });
      } });
    await ready();
    await inference.chat([{ role: "user", content: "Review." }]);
  } finally { db.close(); }
}

try {
  if (id === "search") {
    globalThis.fetch = spendingTools(name => process.send?.(name), "0.008", ready);
    await withSalesLock(fleetDirectory(), lease => searchBusiness(lease, "Australia"));
  } else {
    await modelJob();
  }
} catch (error) {
  if (!(error instanceof Error && /mandate revision .*USD/.test(error.message))) throw error;
  process.send("blocked");
}
