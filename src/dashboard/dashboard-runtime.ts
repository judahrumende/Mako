import { reconcileDependentReviews } from "../conversations/command-compound.js";
import {monitorDiscovery} from "../commerce/discovery-monitor.js";
import {refreshOrganisations} from "../commerce/organisation-refresh.js";
import {refreshAuthorizedAnalytics} from "../commerce/authorized-analytics-scheduler.js";
import {refreshChannelWebsites} from "../commerce/channel-websites.js";
import {refreshChannelFeeds} from "../commerce/channel-refresh.js";
import {refreshGlobalDiscovery} from "../commerce/global-refresh.js";
import { etsyTick } from "../commerce/etsy-publisher.js";
import { syncMarketplace } from "../commerce/marketplace-store.js";
import { startDeliveryServer } from "./service-delivery.js";
import { commercialTick } from "./commercial-operation.js";
import { discoveryTick } from "../commerce/commercial-cycle.js";
import type { Server } from "node:http";
import { dashboardRunsEnabled } from "./dashboard-http.js";
import { maxConcurrentWorkers, withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, agentIds } from "../fleet-paths.js";
import { dispatchDashboardWork } from "../supervisor.js";
import { observeDispatcher } from "../state/dispatcher-observations.js";
import type { ReviewAuthority } from "../conversations/command-execution.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { reconcileDelegations } from "../conversations/delegation-service.js";
import { salesTick } from "./sales-service.js";
import { recordGrowthReview } from "../commerce/growth-service.js";
import { reconcileWorkerCreations } from "../worker-approval.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";
import { fleetPaused } from "../state/fleet-state.js";
import { commercialEnabled } from "../commerce/commercial-mandate.js";
import { runAgentCapabilityScheduler } from "../commerce/agent-capability-scheduler.js";
import { runBusinessPerformanceReview } from "../commerce/business-performance.js";

export function startDashboardRuntime(server: Server, pendingUpgrades: string[], onStartupReviewComplete?:(errors:unknown[])=>void, reviewAuthority?: ReviewAuthority) {
  startDeliveryServer(server);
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
      if (chatDispatchEnabled) for (const id of agentIds()) {
        if (active.size >= maxConcurrentWorkers) break;
        if (active.has(id)) continue;
        try {
          if (!await withWorkerLock(agentDirectory(id), async () => true)) continue;
          if (active.has(id) || active.size >= maxConcurrentWorkers) continue;
          if (id === "chief-of-staff") {
            try { reconcileDependentReviews(reviewAuthority); } catch { /* Keep unrelated work moving. */ }
          }
          const chat = dispatchAgentMessage(id, reviewAuthority);
          if (!chat) continue;
          active.add(id);
          void chat.catch(() => true).then(async dispatched => {
            active.delete(id);
            if (!dispatched && server.listening) await dispatchDashboardWork(active);
          }).catch(() => {});
        } catch { /* An unavailable agent must not prevent other agents from dispatching. */ }
      }
      await dispatchDashboardWork(active);
    } catch {
      // Job state and review records expose failures.
    } finally {
      dispatching = false;
    }
  }, 2_000);
  jobTimer.unref();
  server.once("close", () => clearInterval(jobTimer));
  let reviewing=false;
  async function review(onError?:(error:unknown)=>void){
    if(reviewing || !server.listening) return;
    reviewing=true;
    try { await commercialTick(Date.now(),true); } catch (error) { onError?.(error);console.warn("Commercial review unavailable."); }
    if(commercialEnabled() && !fleetPaused()) {
      try { await runAgentCapabilityScheduler(); } catch (error) { onError?.(error);console.warn("Capability reassessment unavailable."); }
    }
    try { await etsyTick(fetch,()=>server.listening); } catch (error) { onError?.(error);console.warn("Etsy review unavailable."); }
    try { await syncMarketplace(fetch,false,()=>server.listening && !fleetPaused() && commercialEnabled()); } catch (error) { onError?.(error);console.warn("Marketplace reconciliation unavailable."); }
    finally { reviewing=false; }
  }
  const publicReads=new AbortController();
  const refresh=()=>{
    if(!server.listening)return;
    try{monitorDiscovery();}catch{console.warn("Finder performance sampling unavailable.");}
    void Promise.all([refreshOrganisations(publicReads.signal),refreshGlobalDiscovery(publicReads.signal),refreshChannelFeeds(publicReads.signal),refreshChannelWebsites(publicReads.signal),refreshAuthorizedAnalytics(publicReads.signal)])
    .catch(()=>console.warn("Global discovery refresh unavailable."));};
  const publicTimer=setInterval(refresh,300000);
  publicTimer.unref();
  let discovering=false;
  async function discover(onError?:(error:unknown)=>void){
    if(discovering || !server.listening)return;
    discovering=true;
    try{await discoveryTick();}catch(error){onError?.(error);console.warn("Customer Finder intake unavailable.");}
    finally{discovering=false;}
  }
  const discoveryTimer=setInterval(()=>void discover(),30_000);
  discoveryTimer.unref();
  const commercialTimer=setInterval(()=>void review(),30_000);
  commercialTimer.unref();
  server.once("listening",()=>{
    refresh();
    void discover();
    const errors:unknown[]=[];
    void review(error=>errors.push(error)).finally(()=>onStartupReviewComplete?.(errors));
  });
  server.once("close",()=>{
    clearInterval(publicTimer);
    publicReads.abort();
    clearInterval(discoveryTimer);
    clearInterval(commercialTimer);
  });
  let checkingSales = false;
  const salesTimer = setInterval(async () => {
    if (checkingSales) return;
    checkingSales = true;
    try { await salesTick(); }
    catch { /* Check connection status in Sales. */ }
    finally { checkingSales = false; }
  }, 30_000);
  salesTimer.unref();
  server.once("close", () => clearInterval(salesTimer));
  const growthTimer = setInterval(() => {
    try { recordGrowthReview(); } catch { /* Retry when growth evidence is available. */ }
  }, 30_000);
  growthTimer.unref();
  server.once("close", () => clearInterval(growthTimer));
  const performanceTimer = setInterval(() => {
    if (!server.listening) return;
    try { runBusinessPerformanceReview(); } catch { console.warn("Business performance review unavailable."); }
  }, 30_000);
  performanceTimer.unref();
  server.once("listening", () => {
    try { runBusinessPerformanceReview(); } catch { console.warn("Business performance review unavailable."); }
  });
  server.once("close", () => clearInterval(performanceTimer));
}
