import type { Server } from "node:http";
import { dashboardRunsEnabled } from "./dashboard-http.js";
import { maxConcurrentWorkers, withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { dispatchQueue } from "../supervisor.js";
import { work } from "../agent/worker.js";
import { fleetPaused } from "../state/fleet-state.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { reconcileDelegations } from "../conversations/delegation-service.js";
import { salesTick } from "./sales-service.js";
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
      const queue = await dispatchQueue(agentIds(), "dashboard", chatDispatchEnabled);
      if (!server.listening) return;
      for (const { id, kind } of queue.due) {
        if (active.size >= queue.limit || fleetPaused()) break;
        if (kind === "chat" ? !chatDispatchEnabled : process.env.ARCHIPELAGO_FIXTURE_URL) continue;
        if (active.has(id)) continue;
        try {
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          if (!server.listening || fleetPaused()) break;
          const run = kind === "chat" ? dispatchAgentMessage(id) : work(id, true);
          if (!run) continue;
          active.add(id);
          void run.catch(() => {}).finally(() => active.delete(id));
        } catch { /* An unavailable agent must not prevent other agents from dispatching. */ }
      }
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
    try {
      try {
        const { processExpenseRenewals } = await import("../operating-expense-service.js");
        processExpenseRenewals();
      } catch { /* Renewal records remain available for review. */ }
      try { await salesTick(); } catch { /* Check connection status in Sales. */ }
      try {
        const { fulfilDueProducts } = await import("../commerce/product-workflow.js");
        fulfilDueProducts();
      } catch { /* Product records remain available for review. */ }
    }
    catch { /* Check connection status in Sales. */ }
    finally { checkingSales = false; }
  }, 30_000);
  salesTimer.unref();
  server.once("close", () => clearInterval(salesTimer));
}
