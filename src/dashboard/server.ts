import { commandSourceRoute } from "./command-source-route.js";
import { restrictForwardedChief } from "./command-clients.js";
import {commercialProofRoute} from "./commercial-proof-route.js";
import {subscriptionRoute} from "./subscription-routes.js";
import {dealExceptionRoutes} from "./deal-exception-routes.js";
import { scoreboardRoute } from "./portfolio-scoreboard-route.js";
import { storefrontDesignRoutes } from "./storefront-design-routes.js";
import { serviceRoute } from "./service-routes.js";
import { commercialRoute } from "./commercial-operation.js";
import { portfolioRoutes } from "./portfolio-runtime.js";
import { makoLiveRoutes } from "./mako-live.js";
import { businessRoutes } from "./businesses.js";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { firstChatGptSignInUrl } from "../inference/chatgpt-session.js";
import { agentIds } from "../fleet-paths.js";
import { checkoutSandbox } from "./checkout-sandbox.js";
import type { ReviewAuthority } from "../conversations/command-execution.js";
import { decisionRoutes } from "./command-decision-routes.js";
import { fundingDecisionOwner, type AllocationAuthority } from "../conversations/command-approval.js";
import { commandRoutes } from "./command-routes.js";
import { conversationRoutes } from "./conversation-routes.js";
import { connectionRoutes } from "./connection-routes.js";
import { jobRoutes } from "./job-routes.js";
import { commerceRoutes } from "./commerce-routes.js";
import { agentRoutes } from "./agent-routes.js";
import { pageRoutes } from "./page-routes.js";
import { notificationRoutes } from "./workspace-notifications.js";
import { runtimeObservationRoute } from "./runtime-observation.js";
import { startDashboardRuntime } from "./dashboard-runtime.js";
import { bindDashboardWriteGuard, sendJson, type RouteContext, type RouteHandler } from "./dashboard-http.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";
import { upgradeFinanceHistory } from "../manual-finance.js";
import { runtimeHostSession, type HostLeaseSession } from "../continuity/host-coordinator.js";

export function createDashboardServer(options?: { reviewAuthority?: ReviewAuthority; allocationAuthority?: AllocationAuthority;
  onStartupReviewComplete?: (errors: unknown[]) => void; hostSession?: () => Promise<HostLeaseSession | undefined> }) {
  try { upgradeFinanceHistory(); } catch { console.warn("Finance history unavailable. Check the local finance database."); }
  const pendingUpgrades = upgradeExistingAgents();
  const sandbox = checkoutSandbox();
  const routes: RouteHandler[] = [storefrontDesignRoutes, notificationRoutes, decisionRoutes, context => commandRoutes(context, options?.allocationAuthority),
    context => conversationRoutes(context, options?.allocationAuthority), connectionRoutes, jobRoutes, context => commerceRoutes(context, sandbox), agentRoutes];
  async function handleRequest(context: RouteContext) {
    if (restrictForwardedChief(context.pathname, context.request.headers))
      return sendJson(context.response, 403, { error: "Review on your Mac. Use your paired device for Chief chat." });
    if (["POST", "PUT", "PATCH", "DELETE"].includes(context.request.method ?? "")) {
      try {
        const hostSession = await (options?.hostSession ?? runtimeHostSession)();
        hostSession?.assertCurrent();
        if (hostSession) bindDashboardWriteGuard(context.request, () => hostSession.assertCurrent());
      } catch {
        if (!context.response.headersSent) {
          context.response.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        }
        context.response.end(JSON.stringify({ error: "The coordinator cannot confirm this host epoch. New writes are paused." }));
        return;
      }
    }
    for (const route of routes) if (await route(context) !== false) return;
    await pageRoutes(context);
  }
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
    void handleRequest({ request, response, pathname, searchParams, reviewAuthority: options?.reviewAuthority,
      decisionOwner: () => fundingDecisionOwner({ request, authority: options?.allocationAuthority }) });
  });
  routes.unshift(commandSourceRoute, runtimeObservationRoute, commercialProofRoute, subscriptionRoute, dealExceptionRoutes, scoreboardRoute, makoLiveRoutes, businessRoutes(server, import.meta.url), portfolioRoutes(server), serviceRoute, commercialRoute);
  server.once("close", sandbox.close);
  startDashboardRuntime(server, pendingUpgrades,options?.onStartupReviewComplete, options?.reviewAuthority);
  return server;
}

export function dashboardLaunchUrl(origin: string): string {
  return firstChatGptSignInUrl(origin, agentIds().length ? "/settings#connections" : "/agents/new/chief-of-staff") ?? origin;
}

export function startDashboardServer(port = Number(process.env.PORT ?? 4173)): void {
  const server = createDashboardServer();
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${port} is busy. Open your existing dashboard or try PORT=4174 ./scripts/archipelago.sh dashboard.`);
      process.exitCode = 98;
      return;
    }
    console.error("The local dashboard could not bind to its port. Run ./scripts/archipelago.sh doctor.");
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      const url = `http://127.0.0.1:${address.port}`;
      if (process.send && process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN) {
        process.once("disconnect", () => server.close(() => process.exit(0)));
        process.send(address.port);
      }
      console.log(`Mako dashboard ready at ${url}`);
      if (process.platform === "darwin" && process.env.ARCHIPELAGO_OPEN_BROWSER === "1" && !process.env.ARCHIPELAGO_FIXTURE_URL) {
        const browser = spawn("/usr/bin/open", [dashboardLaunchUrl(url)], { stdio: "ignore" });
        browser.on("error", () => {});
        browser.unref();
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env.ARCHIPELAGO_STRIPE_KEYCHAIN === "1") {
    import("./pay-hosted.js").then(module => module.connectStripeKeychain()).then(() => startDashboardServer()).catch(() => {
      console.error("Stripe unavailable. Check your key and Checkout permissions in Keychain Access → Archipelago Stripe.");
      process.exitCode = 1;
    });
  } else startDashboardServer();
}
