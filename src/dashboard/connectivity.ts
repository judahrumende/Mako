import type { Server } from "node:http";
import { withFleetLock } from "../dispatch-lock.js";
import { agentIds, fleetDirectory } from "../fleet-paths.js";
import type { Network } from "../network-path.js";
import { connectivity, continueOnline, observePath, onCurrentHost } from "../state/connectivity.js";
import { localReadOrMutation, readJsonBody, sendJson, type RouteHandler } from "./dashboard-http.js";
import { fleetPaused } from "../state/fleet-state.js";
import { activeMandate } from "../operating-mandate.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { JobStore } from "../state/jobs.js";
import { usageToReview } from "../state/provider-usage.js";
import { monthlyCommitments } from "../state/provider-commitments.js";
import { readFinanceOverview } from "../manual-finance.js";
import { readSales } from "../sales-store.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { connectionHealth } from "./connection-health.js";
import { pendingOrdinaryMail } from "../state/ordinary-mail.js";

function review() {
  const mandate = activeMandate();
  const { budget } = readFinanceOverview(null);
  const tools = businessSalesStatus();
  const pendingMail = pendingOrdinaryMail() + (readSales(db => db.prepare<[], number>(
    "SELECT count(*) FROM sales_messages WHERE state IN ('sending','unconfirmed')").pluck().get()) ?? 0);
  let pendingJobs = 0;
  let pausedAgents = 0;
  let committed = Math.max(tools.reservedMills, tools.reportedMills) * 1_000_000;
  const now = Date.now();
  for (const id of agentIds()) readAgentSnapshot(id, db => {
    const jobs = new JobStore(db, false);
    if (jobs.pauseReason()) pausedAgents++;
    if (jobs.running()?.effectStarted || jobs.reviews().length || usageToReview(db).length) pendingJobs++;
    if (mandate) committed += monthlyCommitments(db, now);
  });
  const extraReserve = Math.max(0, (mandate?.terms.reserveAudCents ?? 0) - budget.reserveCents);
  return {
    paused: fleetPaused(), pausedAgents, pendingMail, pendingJobs, pendingTools: !!tools.pending,
    mandateRevision: mandate?.revision ?? null,
    availableCents: budget.configured ? Math.max(0, budget.availableCents - extraReserve) : null,
    remainingUsdNanos: mandate ? Math.max(0, mandate.terms.monthlyUsdCents * 10_000_000 - committed) : null,
    verifiedRoutes: Object.values(connectionHealth()).filter(route => route.state === "verified").map(route => route.id),
  };
}

export function connectivityRoutes(server: Server, network?: Network): RouteHandler {
  let active = false;
  let notified: string | undefined;
  function resume(outage: string) {
    if (!network || !active) return false;
    if (!network.online()) {
      observePath(false);
      return false;
    }
    return continueOnline(outage, review, () => network.online());
  }
  function observe() {
    if (!network) return;
    try {
      observePath(network.online());
      const saved = connectivity();
      if (saved?.state !== "awaiting" || !onCurrentHost(saved) || notified === saved.outage) return;
      notified = saved.outage;
      network.notify(() => {
        try { resume(saved.outage); } catch { /* Home and Live retain the action. */ }
      });
    } catch { /* The dashboard reads the saved outage independently. */ }
  }
  server.once("listening", () => {
    if (!network) return;
    void withFleetLock(fleetDirectory(), "connectivity", async () => {
      active = true;
      observe();
      const stop = network.watch(observe);
      await new Promise<void>(resolve => server.once("close", () => {
        active = false;
        stop();
        resolve();
      }));
    }).catch(() => { active = false; });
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
      const saved = connectivity();
      if (!saved) return sendJson(response, 200, { state: "online" });
      if (!active || !onCurrentHost(saved)) return sendJson(response, 200, { state: "inactive" });
      sendJson(response, 200, saved.state === "offline" ? { state: "offline" } : { state: "awaiting", outage: saved.outage });
    } catch {
      sendJson(response, 503, { error: "Unable to verify online work." });
    }
  };
}
