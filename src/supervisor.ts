import { spawn } from "node:child_process";
import fs from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent, stateFile } from "./local-config.js";
import { maxConcurrentWorkers, withFleetLock, withWorkerLock } from "./dispatch-lock.js";
import { fleetPaused, emergencyLockdownActive } from "./state/fleet-state.js";
import { agentIds } from "./fleet-paths.js";
import { observeDispatcher } from "./state/dispatcher-observations.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";
import { openAiStatus } from "./inference/openai-session.js";

function dueWork(ids: string[], openAiOnly = false): { ids: string[]; delayMs: number } {
  const now = Date.now();
  let delayMs = 15_000;
  const due: { id: string; at: number }[] = [];
  for (const id of ids) {
    try {
      const file = stateFile(agentDirectory(id));
      if (!fs.existsSync(file)) continue;
      const config = loadAgent(agentDirectory(id));
      const monetary = approvedModelSpending(config).monetary;
      if (!monetary?.automatic) continue;
      if (openAiOnly && monetary.provider !== "openai") continue;
      const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
      try {
        const hasSchedules = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recurring_jobs'").get());
        const state = db.prepare(`SELECT
          EXISTS(SELECT 1 FROM agent_jobs WHERE state = 'running') AS running,
          (SELECT value FROM kv WHERE key = 'archipelago_pause') AS pauseReason,
          (SELECT due_at FROM agent_jobs WHERE state = 'queued'
            AND id NOT LIKE 'chief-chat-%' AND id NOT LIKE 'worker-chat-%'
            ORDER BY due_at, id LIMIT 1) AS nextDueAt,
          ${hasSchedules ? `(SELECT MIN(next_due_at) FROM recurring_jobs AS schedule WHERE enabled = 1
            AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE schedule_id = schedule.id
              AND state IN ('queued', 'running', 'needs_review')))` : "NULL"} AS nextScheduleAt
        `).get() as { running: number; pauseReason: string | undefined; nextDueAt: number | null; nextScheduleAt: number | null };
        if (state.running) {
          due.push({ id, at: -1 });
          continue;
        }
        if (monetary.provider === "openai" && !openAiStatus().connected) continue;
        if (state.pauseReason) continue;
        const dueAt = Math.min(state.nextDueAt ?? Infinity, state.nextScheduleAt ?? Infinity);
        if (dueAt <= now) due.push({ id, at: dueAt });
        else delayMs = Math.min(delayMs, dueAt - now);
      } finally {
        db.close();
      }
    } catch {
      console.error(`Could not read jobs for ${id}. Inspect the agent locally.`);
    }
  }
  return { ids: due.sort((a, b) => a.at - b.at).map(entry => entry.id), delayMs: due.length ? 1000 : delayMs };
}

export async function dispatchDashboardWork(active: Set<string>) {
  if (fleetPaused() || emergencyLockdownActive() || process.env.ARCHIPELAGO_FIXTURE_URL) return;
  const next = dueWork(agentIds().filter(id => !active.has(id)), true);
  const { work } = await import("./agent/worker.js");
  for (const id of next.ids) {
    if (active.size >= maxConcurrentWorkers || fleetPaused()) break;
    if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
    if (active.has(id) || active.size >= maxConcurrentWorkers) continue;
    active.add(id);
    void work(id, true).catch(() => {}).finally(() => active.delete(id));
  }
}

function startWorker(id: string, signal: AbortSignal): Promise<void> {
  const { keyEnv } = loadAgent(agentDirectory(id));
  const env = {
    ARCHIPELAGO_HOME: fleetDirectory(),
    ARCHIPELAGO_ALLOW_PAID: process.env.ARCHIPELAGO_ALLOW_PAID,
    ARCHIPELAGO_FIXTURE_URL: process.env.ARCHIPELAGO_FIXTURE_URL,
    ARCHIPELAGO_SECRETS_DIR: process.env.ARCHIPELAGO_SECRETS_DIR,
    [keyEnv]: process.env[keyEnv],
  };
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./index.js", import.meta.url)), "work", id, "--unattended"], {
      env, stdio: ["ignore", "inherit", "inherit"], signal, killSignal: "SIGTERM",
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 315_000);
    child.once("error", error => {
      if (!signal.aborted) console.error(`Could not start worker ${id}: ${error.message}`);
    });
    child.once("close", code => {
      clearTimeout(timeout);
      if (code !== 0 && !signal.aborted) reject(new Error(`Worker ${id} exited with code ${code}.`));
      else resolve();
    });
  });
}

export async function supervise(once: boolean): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  try {
    const directory = fleetDirectory();
    const supervisedEvaluationAgents = agentIds().filter(id => {
      try {
        const config = loadAgent(agentDirectory(id));
        return !canRunUnattended(config);
      } catch {
        return false;
      }
    });
    if (supervisedEvaluationAgents.length) {
      console.warn(`Manual dispatch only: ${supervisedEvaluationAgents.join(", ")}.`);
    }
    const result = await withFleetLock(directory, "supervisor", async () => {
      observeDispatcher("supervisor", true);
      const heartbeat = setInterval(() => observeDispatcher("supervisor", true), 5_000);
      heartbeat.unref();
      const active = new Map<string, Promise<void>>();
      let workerError: unknown;
      try {
      let last: string | undefined;
      let nextReportCheck = 0;
      let nextAlertCheck = 0;
      do {
        const ids = agentIds();
        const split = last === undefined ? 0 : ids.indexOf(last) + 1;
        const alerts = process.env.ARCHIPELAGO_ALERT_URL;
        const alertToken = process.env.ARCHIPELAGO_ALERT_TOKEN;
        if (alerts && alertToken && Date.now() >= nextAlertCheck && !controller.signal.aborted) {
          nextAlertCheck = Date.now() + 15_000;
          try {
            const { notifyPendingReview } = await import("./alerts.js");
            for (const id of [...ids.slice(split), ...ids.slice(0, split)]) {
              if (await notifyPendingReview(id, alerts, alertToken, controller.signal)) break;
            }
          } catch {
            console.error("Could not check pending Mako alerts.");
          }
        }
        const reports = process.env.ARCHIPELAGO_REPORT_AGENT;
        if (reports && !fleetPaused() && !emergencyLockdownActive() && Date.now() >= nextReportCheck && !controller.signal.aborted) {
          nextReportCheck = Date.now() + 15_000;
          try {
            const { orderOperations } = await import("./order-operations.js");
            await orderOperations(reports).tick();
          } catch {
            console.error(`Report intake for ${reports} is unavailable.`);
          }
        }
        const next = fleetPaused() || emergencyLockdownActive() ? { ids: [], delayMs: 15_000 } :
          dueWork([...ids.slice(split), ...ids.slice(0, split)].filter(id => !active.has(id)));
        for (const id of next.ids) {
          if (active.size >= maxConcurrentWorkers || controller.signal.aborted || fleetPaused() || emergencyLockdownActive()) break;
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          last = id;
          const running = startWorker(id, controller.signal).catch(error => {
            console.error(error instanceof Error ? error.message : "Worker failed.");
            workerError = error;
          }).finally(() => { active.delete(id); });
          active.set(id, running);
        }
        if (!once && !controller.signal.aborted) {
          await delay(Math.min(next.delayMs, active.size ? 250 : 1000), undefined, { signal: controller.signal });
        }
      } while (!once && !controller.signal.aborted);
      if (once) await Promise.all(active.values());
      if (once && workerError) throw workerError;
      return true;
      } finally {
        await Promise.all(active.values());
        clearInterval(heartbeat);
      }
    });
    if (!result) throw new Error("A supervisor is already running for this fleet.");
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
  }
}
