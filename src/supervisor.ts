import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent } from "./local-config.js";
import { maxConcurrentWorkers, withFleetLock, withWorkerLock } from "./dispatch-lock.js";
import { fleetPaused, emergencyLockdownActive } from "./state/fleet-state.js";
import { agentIds } from "./fleet-paths.js";
import { observeDispatcher } from "./state/dispatcher-observations.js";
import { openAiStatus } from "./inference/openai-session.js";
import { DispatchScanPool, DispatchScanWorkerError } from "./dispatch-scan.js";

const scanRetryDelaysMs = [1_000, 2_000, 4_000];

async function dueWork(ids: string[], openAiOnly: boolean, scanner: DispatchScanPool): Promise<{ ids: string[]; delayMs: number }> {
  const result = await scanner.scan(ids, {
    now: Date.now(),
    openAiOnly,
    openAiConnected: !openAiOnly || openAiStatus().connected,
  });
  for (const failure of result.failures) console.error(`Could not read jobs for ${failure.id}. Inspect the agent locally.`);
  return { ids: result.ids, delayMs: result.delayMs };
}

const dashboardDispatchScanner = new DispatchScanPool();

export function mayStartFleetWorker(activeCount: number, aborted = false): boolean {
  return activeCount < maxConcurrentWorkers && !aborted && !fleetPaused() && !emergencyLockdownActive();
}

export async function dispatchDashboardWork(active: Set<string>) {
  if (!mayStartFleetWorker(active.size) || process.env.ARCHIPELAGO_FIXTURE_URL) return;
  const next = await dueWork(agentIds().filter(id => !active.has(id)), true, dashboardDispatchScanner);
  const { work } = await import("./agent/worker.js");
  for (const id of next.ids) {
    if (!mayStartFleetWorker(active.size)) break;
    if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
    if (!mayStartFleetWorker(active.size)) break;
    if (active.has(id)) continue;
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
  const scanPool = new DispatchScanPool();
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
      let scanFailures = 0;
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
        let next: { ids: string[]; delayMs: number };
        try {
          next = fleetPaused() || emergencyLockdownActive() ? { ids: [], delayMs: 15_000 } :
            await dueWork([...ids.slice(split), ...ids.slice(0, split)].filter(id => !active.has(id)), false, scanPool);
          scanFailures = 0;
        } catch (error) {
          const retryDelay = scanRetryDelaysMs[scanFailures++];
          if (once || !(error instanceof DispatchScanWorkerError) || retryDelay === undefined) throw error;
          console.error(`${error.message} Retrying in ${retryDelay} ms.`);
          await delay(retryDelay, undefined, { signal: controller.signal });
          continue;
        }
        for (const id of next.ids) {
          if (!mayStartFleetWorker(active.size, controller.signal.aborted)) break;
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          if (!mayStartFleetWorker(active.size, controller.signal.aborted)) break;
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
    await scanPool.close();
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGINT", stop);
  }
}
