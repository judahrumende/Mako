import type { Server } from "node:http";
import { dashboardRunsEnabled } from "./dashboard-http.js";
import { maxConcurrentWorkers, withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { dispatchDashboardWork, dispatchQueue } from "../supervisor.js";
import { fleetPaused } from "../state/fleet-state.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { reconcileDelegations } from "../conversations/delegation-service.js";
import { salesTick } from "./sales-service.js";
import { recordGrowthReview } from "../commerce/growth-service.js";
import { reconcileWorkerCreations } from "../worker-approval.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";

export function startDashboardRuntime(server: Server, pendingUpgrades: string[]) {
  let checkingOnlinePay = false;
  const onlinePayTimer = setInterval(async () => {
    if (checkingOnlinePay) return;
    checkingOnlinePay = true;
    try {
      const { checkOnlinePayInvoices } = await import("./onlinepay.js");
      await checkOnlinePayInvoices();
    } catch {
      // Connection and invoice errors are shown in Finance.
    } finally {
      checkingOnlinePay = false;
    }
  }, 30_000);
  onlinePayTimer.unref();
  server.once("close", () => clearInterval(onlinePayTimer));
  let dispatching = false;
  let chatDispatchEnabled = false;
  const active = new Set<string>();
  const jobTimer = setInterval(async () => {
    if (dispatching) {
      observeDispatcher("dashboard", !process.env.ARCHIPELAGO_FIXTURE_URL, chatDispatchEnabled);
      return;
    }
    dispatching = true;
    try {
      chatDispatchEnabled = dashboardRunsEnabled();
      observeDispatcher("dashboard", !process.env.ARCHIPELAGO_FIXTURE_URL, chatDispatchEnabled);
      if (pendingUpgrades.length) pendingUpgrades = upgradeExistingAgents(pendingUpgrades);
      try { await reconcileWorkerCreations(); } catch {}
      try { reconcileDelegations(); } catch { /* Retry from the recorded assignment on the next dispatcher check. */ }
      if (fleetPaused() || active.size >= maxConcurrentWorkers) return;
      const queue = await dispatchQueue(agentIds(), "dashboard");
      if (!server.listening) return;
      if (chatDispatchEnabled) for (const id of queue.chatIds) {
        if (active.size >= maxConcurrentWorkers) break;
        if (active.has(id)) continue;
        try {
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          if (active.has(id) || active.size >= maxConcurrentWorkers) continue;
          const chat = dispatchAgentMessage(id);
          if (!chat) continue;
          active.add(id);
          void chat.catch(() => true).then(async dispatched => {
            active.delete(id);
            if (!dispatched && server.listening) await dispatchDashboardWork(active);
          }).catch(() => {});
        } catch { /* An unavailable agent must not prevent other agents from dispatching. */ }
      }
      await dispatchDashboardWork(active, queue.ids);
    } catch {
      // Job state and review records expose failures.
    } finally {
      dispatching = false;
    }
  }, 2_000);
  jobTimer.unref();
  server.once("close", () => clearInterval(jobTimer));
  let checkingSales = false;
  const salesTimer = setInterval(async () => {
    if (checkingSales) return;
    checkingSales = true;
    try { await salesTick(); recordGrowthReview(); }
    catch { /* Check connection status in Sales. */ }
    finally { checkingSales = false; }
  }, 30_000);
  salesTimer.unref();
  server.once("close", () => clearInterval(salesTimer));
}
