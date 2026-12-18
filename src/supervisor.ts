import { activeAgentIds } from "./worker-retirement-state.js";
import { spawn } from "node:child_process";
import { setImmediate as yieldTurn, setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { agentDirectory, canRunUnattended, fleetDirectory, loadAgent, type ProviderId } from "./local-config.js";
import { executionCapacity, withExecutionSlot, withFleetLock, withWorkerLock } from "./dispatch-lock.js";
import { JobStore, conversationJobPrefix, executionStatus, nextExecutionChange } from "./state/jobs.js";
import { readAgentSnapshot } from "./state/agent-snapshot.js";
import { agentSummaryIndex } from "./state/agent-summary.js";
import { hasConversationMessages } from "./conversations/conversation-records.js";
import { conversationTurnRelation, outstandingTurn } from "./conversations/conversation-turns.js";
import { agentIds } from "./fleet-paths.js";
import { connectivity } from "./state/connectivity.js";
import { growthReviewPrompt } from "./commerce/growth-service.js";
import { queuedReviewFunding, scheduleChiefReview } from "./commerce/objectives.js";
import { fleetPaused, requireExecutionHost } from "./state/fleet-state.js";
import { dispatchDelayMs, observeDispatcher } from "./state/dispatcher-observations.js";
import { approvedModelSpending } from "./inference/approved-model-spending.js";
import { openAiStatus } from "./inference/openai-session.js";
import { cooldownUntil } from "./inference/provider-cooldown.js";
import { minimumReservationNanos } from "./inference/chatgpt.js";
import { remainingMonthlyAllowance, spendingTotals } from "./state/provider-usage.js";
import { monthlyCommitments } from "./state/provider-commitments.js";
import { activeMandate, remainingAfterCommitments } from "./operating-mandate.js";
import { businessSalesStatus } from "./integrations/business-sales.js";
import { fileWorkScope } from "./state/conversation-files.js";
import { parseChiefModelSelection } from "./inference/chief-models.js";

const recoverFirst = -1;
type Candidate = { id: string; at: number; priority: number; kind: "chat" | "queue"; required: number; ceiling: number };
const queueIndex = agentSummaryIndex((id, now) => readAgentSnapshot(id, (db, config) => {
  const jobs = new JobStore(db, false);
  const { monetary, preferred } = approvedModelSpending(config);
  const paused = !!jobs.pauseReason();
  const active = jobs.running();
  const running = !!active;
  const executing = active && executionStatus(active, now) === "fresh";
  let expiresAt = new Date(now).setUTCHours(24, 0, 0, 0);
  if (active) expiresAt = Math.min(expiresAt, nextExecutionChange(active, now));
  const deadlines = running ? [{ priority: 0, at: recoverFirst, wait: 0 }] : paused ? [] :
    jobs.dispatchDeadlines().map(({ id, priority, at }) => {
      if (!id.startsWith("objective-")) return { priority, at, wait: jobs.fundingWait(id) };
      const { minimum, deadline } = queuedReviewFunding(db, config, id, now);
      expiresAt = Math.min(expiresAt, deadline);
      return { priority, at, wait: minimum };
    });
  const schedule = !running && !paused ? jobs.nextSchedule() : undefined;
  if (schedule !== undefined) deadlines.push({ priority: 3, at: schedule, wait: 0 });
  const chat = hasConversationMessages(db) ? db.prepare<{ blocked: number },
    { at: number; expectedJobId: string; modelSelection: string | null }>(`
    SELECT CASE WHEN jobState='running' THEN ${recoverFirst} ELSE COALESCE(dueAt,0) END AS at, expectedJobId, modelSelection
    FROM ${conversationTurnRelation(db, conversationJobPrefix(id))} WHERE ${outstandingTurn}
    AND (NOT @blocked OR jobState='running') ORDER BY at,createdAt,messageRow LIMIT 1
  `).get({ blocked: Number(paused || jobs.reviews().length > 0) }) : undefined;
  const selected = chat?.modelSelection ? parseChiefModelSelection(JSON.parse(chat.modelSelection)) : undefined;
  const fallback = chat && jobs.fallbackReason(chat.expectedJobId);
  const chatProvider = selected?.provider ?? (chat && fileWorkScope(db, chat.expectedJobId) ? monetary?.provider : fallback ? "openai" : preferred);
  let required = 0;
  let available = Infinity;
  const ceiling = monetary?.provider === "openai" ? monetary.budget.maxRequestNanos : 0;
  if ((deadlines.length || chat) && !running && monetary) {
    if (monetary.provider === "openai") {
      available = Math.min(ceiling, remainingMonthlyAllowance(db, monetary.budget));
      required = available >= minimumReservationNanos ? minimumReservationNanos : Infinity;
    } else {
      const ceiling = config.unattended ? config.unattended.maxRequestNanos : 1;
      const totals = spendingTotals(db, ceiling);
      required = totals.daily + ceiling <= config.dailyLimitNanos && totals.lifetime + ceiling <= config.lifetimeLimitNanos
        ? ceiling : Infinity;
    }
  }
  let committed: number | null;
  try { committed = monthlyCommitments(db, now); } catch { committed = null; }
  const pendingReview = id === "chief-of-staff" && !paused && !running && monetary?.provider === "openai" && monetary.automatic &&
    db.prepare("SELECT 1 FROM commercial_objectives WHERE status='active' AND jobId IS NULL AND deadline>? LIMIT 1").get(now);
  return { expiresAt, value: { deadlines, running, executing, pendingReview, chatAt: chat?.at, chatProvider, required, committed, ceiling, available,
    chatWait: chat ? jobs.fundingWait(chat.expectedJobId) : 0,
    provider: monetary?.automatic ? monetary.provider : null, capped: Boolean(config.unattended) } };
}));

export async function dispatchQueue(ids: string[], mode: "dashboard" | "supervisor", chatEnabled = false) {
  const automatic = mode === "supervisor" || !process.env.ARCHIPELAGO_FIXTURE_URL;
  if (fleetPaused()) {
    observeDispatcher(mode, automatic, chatEnabled, { throttle: "Fleet automation is paused." });
    return { ids: [], chatIds: [], due: [], unavailable: [], delayMs: 15_000, limit: 0 };
  }
  const { limit, reason, pressure } = executionCapacity(fleetDirectory());
  if (!limit) {
    observeDispatcher(mode, automatic, chatEnabled, { throttle: reason });
    return { ids: [], chatIds: [], due: [], unavailable: [], delayMs: 2000, limit };
  }
  const offline = connectivity();
  const scanStart = performance.now();
  const read = queueIndex(ids, Date.now());
  let mandate: ReturnType<typeof activeMandate>;
  try { mandate = activeMandate(); }
  catch {
    observeDispatcher(mode, automatic, chatEnabled, { throttle: "Waiting for the operating mandate to be verified." });
    return { ids: [], chatIds: [], due: [], unavailable: [], delayMs: 2000, limit: 0 };
  }
  let committed = 0;
  const candidates: Candidate[] = [];
  const unavailable: string[] = [];
  let connected: boolean | undefined;
  const shared = new Map<ProviderId, number>();
  let executing = 0;
  let limited = false;
  let deadline = performance.now() + 10;
  for (const id of ids) {
    if (performance.now() >= deadline) {
      await yieldTurn();
      deadline = performance.now() + 10;
    }
    try {
      let row = read(id);
      if (row.pendingReview && !offline && !fleetPaused() && !process.env.ARCHIPELAGO_FIXTURE_URL &&
          scheduleChiefReview()) row = read(id);
      const { deadlines, provider, running, chatAt, chatProvider } = row;
      if (row.executing) executing++;
      committed += row.committed ?? Infinity;
      function offer(kind: Candidate["kind"], model: ProviderId | undefined, at: number, priority: number, wait: number) {
        const recovery = at === recoverFirst;
        if (model && !recovery) {
          const until = shared.get(model) ?? cooldownUntil(model, id);
          if (model !== "openrouter") shared.set(model, until);
          if (until > Date.now()) {
            limited = true;
            return;
          }
        }
        const blocked = mandate && (!row.capped || model === "openai" && !mandate.terms.openAi);
        const needed = model === "openai" ? Math.max(row.required, Math.min(wait, row.ceiling)) : row.required;
        const required = recovery || model === "chatgpt" ? 0 : blocked || needed > row.available ? Infinity : needed;
        candidates.push({ id, kind, at, priority, required, ceiling: model === "openai" ? row.ceiling : required });
      }
      if (!offline && mode === "dashboard" && chatAt != null) offer("chat", chatProvider, chatAt, chatAt === recoverFirst ? 0 : 2, row.chatWait);
      if (!deadlines.length || !provider || (mode === "dashboard" && provider !== "openai")) continue;
      if (offline && !running) {
        if (id === "chief-of-staff") {
          const local = readAgentSnapshot(id, db => new JobStore(db, false).nextLocalReview(growthReviewPrompt));
          if (local) candidates.push({ id, at: local.dueAt, kind: "queue", priority: 3, required: 0, ceiling: 0 });
        }
        continue;
      }
      if (!running && provider === "openai" && !(connected ??= openAiStatus().connected)) continue;
      for (const entry of deadlines) offer("queue", provider, entry.at, entry.priority, entry.wait);
    } catch {
      committed = Infinity;
      unavailable.push(id);
    }
  }
  const now = Date.now();
  let remaining = Number.MAX_SAFE_INTEGER;
  if (mandate && candidates.some(job => job.required > 0)) {
    try { remaining = remainingAfterCommitments(mandate.terms, businessSalesStatus(now), committed); }
    catch { remaining = 0; }
  }
  let unfunded = false;
  let counting = false;
  const offered = new Set<string>();
  const queues = new Set<string>();
  const due = candidates.filter(job => job.at <= now)
    .sort((a, b) => a.priority - b.priority || a.at - b.at)
    .filter(job => {
      if (offered.has(job.id)) return false;
      if (job.kind === "queue") {
        if (queues.has(job.id)) return false;
        queues.add(job.id);
      }
      // Counts can finish out of order. Only the first contender may use
      // partial headroom, including while it is counting on a later tick.
      if (job.required > remaining || job.required && counting && job.ceiling > remaining) {
        unfunded = true;
        return false;
      }
      offered.add(job.id);
      counting ||= job.ceiling > 0;
      remaining = Math.max(0, remaining - job.ceiling);
      return true;
    });
  const slowScan = pressure && performance.now() - scanStart >= 100;
  const throttle = [reason, slowScan && "Check the slow queue scan before considering hardware.",
    limited && "Waiting for the provider rate limit to reset.",
    unfunded && "Some jobs are waiting for verified model funding or permission."].filter(Boolean).join(" ") || null;
  const host = !offline && !limited && !unfunded && !unavailable.length && !slowScan ? pressure : undefined;
  const overdue = host
    ? due.filter(job => job.kind === "queue" && job.at !== recoverFirst && now - job.at >= dispatchDelayMs) : [];
  const first = overdue[0];
  const blocked = automatic && executing === limit && first && overdue.length > limit && !fleetPaused() &&
    await withWorkerLock(agentDirectory(first.id), async () =>
      !await withExecutionSlot(fleetDirectory(), async () => true)).catch(() => false);
  const missed = host && blocked
    ? { ...host, overdue: overdue.length, oldestMs: overdue.reduce((age, job) => Math.max(age, now - job.at), 0) }
    : undefined;
  observeDispatcher(mode, automatic, chatEnabled, { throttle, hostLimit: host?.resource, missed });
  const chatIds = due.filter(job => job.kind === "chat").map(job => job.id);
  const queueIds = due.filter(job => job.kind === "queue").map(job => job.id);
  const delayMs = due.length ? 1000 : candidates.reduce((delay, job) => job.at > now ? Math.min(delay, job.at - now) : delay, 15_000);
  return { ids: queueIds, chatIds, due, unavailable, delayMs, limit };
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
        const ids = activeAgentIds();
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
        const next = fleetPaused() ? { ids: [], delayMs: 15_000, unavailable: [], limit: 0 } :
          await dispatchQueue([...ids.slice(split), ...ids.slice(0, split)], "supervisor");
        for (const id of next.unavailable) console.error(`Could not read jobs for ${id}. Inspect the agent locally.`);
        for (const id of next.ids) {
          if (active.size >= next.limit || controller.signal.aborted || fleetPaused()) break;
          if (active.has(id)) continue;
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
