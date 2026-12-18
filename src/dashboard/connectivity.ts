import type { Server } from "node:http";
import { withFleetLock } from "../dispatch-lock.js";
import { agentIds, fleetDirectory } from "../fleet-paths.js";
import type { Network } from "../network-path.js";
import { connectivity, connectivityStatus, continueOnline, observePath } from "../state/connectivity.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";
import { fleetPaused } from "../state/fleet-state.js";
import { activeMandate, remainingFleetUsdNanos } from "../operating-mandate.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { JobStore } from "../state/jobs.js";
import { usageToReview } from "../state/provider-usage.js";
import { readOperatingFunds } from "../manual-finance.js";
import { readSales } from "../sales-store.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { connectionHealth } from "./connection-health.js";
import { pendingOrdinaryMail } from "../state/ordinary-mail.js";
import { pendingCheckouts } from "./onlinepay.js";

function review() {
  const now = Date.now();
  const mandate = activeMandate();
  const funds = readOperatingFunds(mandate?.terms, now);
  const tools = businessSalesStatus(now);
  const pendingMail = pendingOrdinaryMail() + (readSales(db => db.prepare<[], number>(
    "SELECT count(*) FROM sales_messages WHERE state IN ('sending','unconfirmed')").pluck().get()) ?? 0);
  let pendingJobs = 0;
  let pausedAgents = 0;
  const unavailableAgents: string[] = [];
  for (const id of agentIds()) {
    try {
      readAgentSnapshot(id, db => {
        const jobs = new JobStore(db, false);
        if (jobs.pauseReason()) pausedAgents++;
        if (jobs.running()?.effectStarted || jobs.reviews().length || usageToReview(db).length) pendingJobs++;
      });
    } catch { unavailableAgents.push(id); }
  }
  const usdUnverified = tools.unreportedReadCalls > 0 || unavailableAgents.length > 0;
  return {
    paused: fleetPaused(), pausedAgents, pendingMail, pendingJobs, unavailableAgents, usdUnverified,
    pendingCheckouts: pendingCheckouts(),
    pendingTools: !!tools.pending || tools.unreportedReadCalls > 0 || tools.unreportedCalls > 0,
    mandateRevision: mandate?.revision ?? null,
    availableCents: funds.configured ? funds.availableAudCents : null,
    remainingUsdNanos: !mandate ? null : usdUnverified ? 0 : remainingFleetUsdNanos(mandate.terms, tools, now),
    verifiedRoutes: Object.values(connectionHealth()).filter(route => route.state === "verified").map(route => route.id),
  };
}

export function connectivityRoutes(server: Server, network?: Network): RouteHandler {
  let active = false;
  let stop: (() => void) | undefined;
  let recovery: NodeJS.Timeout | undefined;
  function resume(outage: string) {
    if (!network || !active) return false;
    if (!network.online()) {
      observePath(false);
      return false;
    }
    return continueOnline(outage, review, () => network.online());
  }
  function recheck() {
    recovery = undefined;
    if (!network || !active) return;
    try { observe(network.online()); }
    catch {
      // An unavailable probe proves neither recovery nor a second outage.
      recovery = setTimeout(recheck, 1500);
      recovery.unref();
    }
  }
  function observe(online: boolean) {
    if (!network) return;
    try {
      observePath(online);
      if (!active) return;
      const saved = connectivity();
      if (saved?.state !== "awaiting") {
        clearTimeout(recovery);
        recovery = undefined;
        return;
      }
      if (recovery) return;
      // Allow the network path to settle. The durable outage ID fences stale callbacks.
      recovery = setTimeout(() => {
        recovery = undefined;
        if (!active) return;
        try {
          if (resume(saved.outage)) return;
        } catch { /* A failed review leaves the connectivity hold in place. */ }
        recheck();
      }, 1500);
      recovery.unref();
    } catch {
      if (active && !recovery) {
        recovery = setTimeout(recheck, 5000);
        recovery.unref();
      }
    }
  }
  server.once("listening", () => {
    if (!network) return;
    let retry: NodeJS.Timeout | undefined;
    const closed = new Promise<void>(resolve => server.once("close", () => {
      active = false;
      clearTimeout(retry);
      clearTimeout(recovery);
      stop?.();
      resolve();
    }));
    async function acquire(path: Network) {
      try {
        if (!stop) {
          stop = path.watch(observe);
          observe(path.online());
        }
        await withFleetLock(fleetDirectory(), "connectivity", async () => {
          active = true;
          observe(path.online());
          await closed;
        });
      } catch {
        active = false;
        observe(false);
      }
      if (server.listening) retry = setTimeout(() => void acquire(path), 500);
    }
    void acquire(network);
  });
  return async ({ request, response, pathname }) => {
    if (pathname !== "/api/connectivity") return false;
    if (!localReadOrMutation(request)) return sendJson(response, 403, { error: "Open the local dashboard." });
    try {
      if (request.method === "POST") {
        const body = await readJsonBody(request);
        const result = body && typeof body === "object" && "outage" in body && typeof body.outage === "string" && resume(body.outage);
        if (!result) return sendJson(response, 409, { error: "No matching outage on this host." });
        return sendJson(response, 200, { state: "online", review: result });
      } else if (request.method !== "GET") return sendJson(response, 405, {});
      if (network && !stop) return sendJson(response, 200, { state: "unavailable" });
      const saved = connectivityStatus();
      sendJson(response, 200, !active && saved.state === "awaiting" ? { state: "inactive" } : saved);
    } catch {
      sendJson(response, 503, { error: "Unable to verify online work." });
    }
  };
}
