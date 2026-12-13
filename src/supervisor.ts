import { spawn } from "node:child_process";
import { setImmediate as yieldTurn, setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent } from "./local-config.js";
import { maxConcurrentWorkers, withFleetLock, withWorkerLock } from "./dispatch-lock.js";
import { JobStore, conversationJobPrefix } from "./state/jobs.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { agentSummaryIndex } from "./state/agent-summary.js";
import { hasConversationMessages } from "./conversations/conversation-records.js";
import { conversationTurnRelation, outstandingTurn } from "./conversations/conversation-turns.js";
import { agentIds } from "./fleet-paths.js";
import { connectivity } from "./state/connectivity.js";
import { growthReviewPrompt } from "./commerce/growth-service.js";
import { isProspect, scheduleChiefReview } from "./commerce/objectives.js";
import { fleetPaused, requireExecutionHost } from "./state/fleet-state.js";
import { observeDispatcher } from "./state/dispatcher-observations.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";
import { openAiStatus } from "./inference/openai-session.js";

const recoverFirst = -1;
const noDeadline = Infinity;
const queueIndex = agentSummaryIndex(id => readAgentSnapshot(id, (db, config) => {
  const jobs = new JobStore(db, false);
  const monetary = approvedModelSpending(config).monetary;
  const paused = !!jobs.pauseReason();
  const running = !!jobs.running();
  const queued = !running && !paused ? jobs.next(false) : undefined;
  const dueAt = running ? recoverFirst : paused ? noDeadline : Math.min(queued?.dueAt ?? noDeadline, jobs.nextSchedule() ?? noDeadline);
  const chatAt = hasConversationMessages(db) ? db.prepare<{ blocked: number }, { at: number | null }>(`
    SELECT MIN(CASE WHEN jobState='running' THEN ${recoverFirst} WHEN @blocked THEN NULL ELSE COALESCE(dueAt,0) END) AS at
    FROM ${conversationTurnRelation(db, conversationJobPrefix(id))} WHERE ${outstandingTurn}
  `).get({ blocked: Number(paused || jobs.reviews().length > 0) })?.at : null;
  const pendingReview = id === "chief-of-staff" && !paused && !running && ((queued && isProspect(queued)) || dueAt > Date.now()) &&
    db.prepare("SELECT 1 FROM commercial_objectives WHERE status='active' AND jobId IS NULL LIMIT 1").get() !== undefined;
  return { expiresAt: Infinity, value: { dueAt, running, chatAt, pendingReview, provider: monetary?.automatic ? monetary.provider : null } };
}));

export async function dispatchQueue(ids: string[], mode: "dashboard" | "supervisor") {
  const offline = connectivity();
  const read = queueIndex(ids, Date.now());
  const chats: { id: string; at: number }[] = [];
  const candidates: { id: string; at: number }[] = [];
  const unavailable: string[] = [];
  let connected: boolean | undefined;
  let deadline = performance.now() + 10;
  for (const id of ids) {
    if (performance.now() >= deadline) {
      await yieldTurn();
      deadline = performance.now() + 10;
    }
    try {
      const { dueAt, provider, running, chatAt, pendingReview } = read(id);
      if (!offline && mode === "dashboard" && chatAt != null) chats.push({ id, at: chatAt });
      if (!provider || (mode === "dashboard" && provider !== "openai")) continue;
      if (offline && !running) {
        if (id === "chief-of-staff" && dueAt !== noDeadline) {
          const local = readAgentSnapshot(id, db => new JobStore(db, false).nextLocalReview(growthReviewPrompt));
          if (local) candidates.push({ id, at: local.dueAt });
        }
        continue;
      }
      if (!running && provider === "openai" && !(connected ??= openAiStatus().connected)) continue;
      if (pendingReview && !offline && !fleetPaused() && !process.env.ARCHIPELAGO_FIXTURE_URL &&
          scheduleChiefReview()) candidates.push({ id, at: Date.now() });
      else if (dueAt !== noDeadline) candidates.push({ id, at: dueAt });
    } catch {
      unavailable.push(id);
    }
  }
  const now = Date.now();
  const chatIds = chats.filter(chat => chat.at <= now).map(chat => chat.id);
  const due = candidates.filter(job => job.at <= now).sort((a, b) => a.at - b.at);
  const delayMs = due.length ? 1000 : candidates.reduce((delay, job) => Math.min(delay, job.at - now), 15_000);
  return { ids: due.map(entry => entry.id), chatIds, unavailable, delayMs };
}

export async function dispatchDashboardWork(active: Set<string>, candidates?: string[]) {
  if (fleetPaused() || process.env.ARCHIPELAGO_FIXTURE_URL) return;
  const ids = candidates ?? (await dispatchQueue(agentIds(), "dashboard")).ids;
  const { work } = await import("./agent/worker.js");
  for (const id of ids) {
    if (active.size >= maxConcurrentWorkers || fleetPaused()) break;
    if (active.has(id)) continue;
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
  requireExecutionHost();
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
            console.error("Could not check pending Archipelago alerts.");
          }
        }
        const reports = process.env.ARCHIPELAGO_REPORT_AGENT;
        if (reports && !fleetPaused() && Date.now() >= nextReportCheck && !controller.signal.aborted) {
          nextReportCheck = Date.now() + 15_000;
          try {
            const { orderOperations } = await import("./order-operations.js");
            await orderOperations(reports).tick();
          } catch {
            console.error(`Report intake for ${reports} is unavailable.`);
          }
        }
        const next = fleetPaused() ? { ids: [], delayMs: 15_000, unavailable: [] } :
          await dispatchQueue([...ids.slice(split), ...ids.slice(0, split)].filter(id => !active.has(id)), "supervisor");
        for (const id of next.unavailable) console.error(`Could not read jobs for ${id}. Inspect the agent locally.`);
        for (const id of next.ids) {
          if (active.size >= maxConcurrentWorkers || controller.signal.aborted || fleetPaused()) break;
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          last = id;
          const running = startWorker(id, controller.signal).catch(error => {
            console.error(error instanceof Error ? error.message : "Worker failed.");
            workerError = error;
          }).finally(() => { active.delete(id); });
          active.set(id, running);
        }
        if (!once && !controller.signal.aborted) {
          await delay(active.size ? Math.min(next.delayMs, 250) : next.delayMs, undefined, { signal: controller.signal });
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
