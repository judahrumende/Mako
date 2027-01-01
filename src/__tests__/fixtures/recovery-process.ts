import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createDatabase } from "../../state/database.js";
import { JobStore } from "../../state/jobs.js";
import { createOpenRouter } from "../../inference/openrouter.js";
import { createOpenAi } from "../../inference/chatgpt.js";
import { ProviderUsageLedger, reconcileUsage } from "../../state/provider-usage.js";
import { privateWrite } from "../../inference/chatgpt-session.js";
import { withSalesLock } from "../../dispatch-lock.js";
import { dispatchCommunicationEffect, reconcileCommunicationEffect } from "../../commerce/communication-effects.js";

const [mode, dbPath, ledgerPath, effectId] = process.argv.slice(2);
const record = (value: unknown) => {
  const entries = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as unknown[] : [];
  entries.push(value);
  fs.writeFileSync(ledgerPath, JSON.stringify(entries));
};

if (mode === "manager-reconcile-after-shared-settlement-crash") {
  const db = createDatabase(dbPath).raw;
  try {
    db.function("mako_fixture_crash_reconcile", () => process.kill(process.pid, "SIGKILL"));
    db.exec(`CREATE TEMP TRIGGER crash_after_shared_manager_settlement
      BEFORE UPDATE OF status ON provider_usage
      BEGIN SELECT mako_fixture_crash_reconcile(); END;`);
    reconcileUsage(db, effectId, 1_505_000);
    process.stdout.write("reconciled\n");
  } finally {
    db.close();
  }
  process.exit(0);
}

if (mode === "provider-accept-and-crash" || mode === "provider-restart") {
  const db = createDatabase(dbPath).raw;
  try {
    const transport: typeof fetch = async (_input, init) => {
      record({ payload: String(init?.body), providerId: "fixture-provider-receipt-1", accepted: true });
      if (mode === "provider-accept-and-crash") process.kill(process.pid, "SIGKILL");
      return Response.json({ id: "fixture-provider-receipt-1", model: "z-ai/glm-5.3-flash-20260826",
        usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52, cost: 0.000012 },
        choices: [{ message: { content: "fixture answer" }, finish_reason: "stop" }] });
    };
    const model = createOpenRouter({ db, apiKey: "fixture-only", dailyLimitNanos: 1_000_000,
      lifetimeLimitNanos: 1_000_000, requestCeilingNanos: 100_000, boundRequestCost: true, transport, jobId: "fixture-job" });
    await model.chat([{ role: "user", content: "fixture request" }]);
    process.stdout.write("dispatched\n");
  } catch (error) {
    process.stdout.write(`blocked:${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    db.close();
  }
  process.exit(0);
}

if (mode === "openai-accept-and-crash" || mode === "openai-restart" || mode === "openai-managed-reservation-and-crash") {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  const db = createDatabase(dbPath).raw;
  try {
    if (mode === "openai-managed-reservation-and-crash") {
      // Kill after managed spend commits, immediately before provider_usage inserts.
      (ProviderUsageLedger.prototype as unknown as { insert: () => never }).insert = () => process.kill(process.pid, "SIGKILL");
    }
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/responses/input_tokens")) {
        record({ kind: "token_count", payload: String(init?.body) });
        return Response.json({ input_tokens: 40 });
      }
      record({ kind: "accepted", payload: String(init?.body), providerId: "fixture-openai-receipt-1" });
      if (mode === "openai-accept-and-crash") process.kill(process.pid, "SIGKILL");
      const response = { id: "fixture-openai-receipt-1", model: "gpt-6-luna", status: "completed",
        usage: { input_tokens: 40, output_tokens: 12 },
        output: [{ type: "message", content: [{ type: "output_text", text: "fixture answer" }] }] };
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    };
    const model = createOpenAi({ db, jobId: effectId === "-" ? "fixture-job" : effectId, transport },
      { monthlyLimitNanos: 10_000_000, maxRequestNanos: 2_000_000 });
    await model.chat([{ role: "user", content: "fixture request" }]);
    process.stdout.write("dispatched\n");
  } catch (error) {
    process.stdout.write(`blocked:${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    db.close();
  }
  process.exit(0);
}

if (mode === "worker-crash-before-complete" || mode === "worker-overrun-crash-after-manager-settlement" ||
    mode === "worker-overrun-manager-settlement-locked" || mode === "worker-restart") {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-only-key", checkedAt: Date.now() }));
  globalThis.fetch = (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname.endsWith("/responses/input_tokens")) {
      record({ kind: "token_count", payload: String(init?.body) });
      return Response.json({ input_tokens: 40 });
    }
    record({ kind: "accepted", payload: String(init?.body), providerId: "fixture-openai-receipt-1" });
    const response = { id: "fixture-openai-receipt-1", model: "gpt-6-luna", status: "completed",
      usage: { input_tokens: 40, output_tokens: 12 },
      output: [{ type: "message", content: [{ type: "output_text", text: "Fixture response." }] }] };
    return new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`,
      { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  if (mode === "worker-crash-before-complete") {
    JobStore.prototype.complete = function (..._args: Parameters<JobStore["complete"]>) {
      process.kill(process.pid, "SIGKILL");
    };
  }
  let managerLock: Database.Database | undefined;
  if (mode === "worker-overrun-crash-after-manager-settlement") {
    const recordUsage = ProviderUsageLedger.prototype.record;
    let records = 0;
    ProviderUsageLedger.prototype.record = function (...args: Parameters<ProviderUsageLedger["record"]>) {
      if (++records === 2) process.kill(process.pid, "SIGKILL");
      return recordUsage.call(this, ...args);
    };
  }
  try {
    globalThis.fetch = (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/responses/input_tokens")) {
        record({ kind: "token_count", payload: String(init?.body) });
        return Response.json({ input_tokens: 40 });
      }
      const overrun = mode === "worker-overrun-crash-after-manager-settlement" ||
        mode === "worker-overrun-manager-settlement-locked";
      const providerId = overrun ? "fixture-openai-overrun-receipt-1" : "fixture-openai-receipt-1";
      record({ kind: "accepted", payload: String(init?.body), providerId });
      if (mode === "worker-overrun-manager-settlement-locked") {
        managerLock = new Database(path.join(process.env.ARCHIPELAGO_HOME ?? path.dirname(dbPath), "commercial-operation.db"),
          { timeout: 0 });
        managerLock.exec("BEGIN IMMEDIATE");
      }
      const response = { id: providerId, model: "gpt-6-luna", status: "completed",
        usage: { input_tokens: 40, output_tokens: overrun ? 3000 : 12 },
        output: [{ type: "message", content: [{ type: "output_text",
          text: overrun ? "Over-reservation fixture answer." : "Fixture response." }] }] };
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response })}\n\n`,
        { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
    const { work } = await import("../../agent/worker.js");
    const result = await work(effectId);
    process.stdout.write(`worker:${result.state}${result.error ? `:${result.error}` : ""}\n`);
  } finally {
    if (managerLock) {
      managerLock.exec("ROLLBACK");
      managerLock.close();
    }
  }
  process.exit(0);
}

if (["mail-accept-and-crash", "mail-restart", "mail-reconcile", "mail-reconcile-missing"].includes(mode)) {
  const home = path.dirname(dbPath);
  const evidence = (db: Parameters<Parameters<typeof dispatchCommunicationEffect>[2]>[0], spec: Parameters<Parameters<typeof dispatchCommunicationEffect>[2]>[1]) => ({
    businessId: spec.businessId, seller: spec.seller, offerId: spec.offerId, recipient: spec.recipient,
    channel: "email" as const, messageClass: spec.messageClass, permission: "confirmed" as const,
    lawful: true, platformAllowed: true, disclosure: true, owned: true, optedOut: false,
    termsUnchanged: true, fundsAvailable: true, lockdownClear: true,
  });
  const resolve = (db: Parameters<typeof evidence>[0], spec: Parameters<typeof evidence>[1]) => evidence(db, spec);
  const send = async (spec: Parameters<typeof evidence>[1], id: string) => {
    record({ effectId: id, spec, receipt: { id: "fixture-mail-receipt-1", threadId: "fixture-thread" } });
    if (mode === "mail-accept-and-crash") process.kill(process.pid, "SIGKILL");
    return { id: "fixture-mail-receipt-1", threadId: "fixture-thread" };
  };
  try {
    const result = await withSalesLock(home, async lease => mode === "mail-reconcile" || mode === "mail-reconcile-missing"
      ? reconcileCommunicationEffect(lease, effectId, async (spec, id) => {
        if (mode === "mail-reconcile-missing") return null;
        const entries = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as Array<{ effectId: string; spec: typeof spec; receipt: { id: string; threadId: string } }>;
        return entries.find(entry => entry.effectId === id && JSON.stringify(entry.spec) === JSON.stringify(spec))?.receipt ?? null;
      })
      : dispatchCommunicationEffect(lease, effectId, resolve, send));
    process.stdout.write(`${result?.state ?? "lock-unavailable"}\n`);
  } catch (error) {
    process.stdout.write(`blocked:${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exit(0);
}

throw new Error(`Unknown recovery fixture mode: ${mode}`);
