import { productRoutes } from "./product-routes.js";
import { customerIntakePilot } from "./customer-intake-routes.js";
import type { IntakeDelivery } from "../customer-intake.js";
import { agentMailRoutes } from "./agent-mail-routes.js";
import { operatingExpenseRoutes } from "./operating-expense-routes.js";
import { agentScreenRoutes } from "./agent-screen.js";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { firstChatGptSignInUrl } from "../inference/chatgpt-session.js";
import { agentIds } from "../fleet-paths.js";
import { checkoutSandbox } from "./checkout-sandbox.js";
import { conversationRoutes } from "./conversation-routes.js";
import { connectionRoutes } from "./connection-routes.js";
import { jobRoutes } from "./job-routes.js";
import { commerceRoutes } from "./commerce-routes.js";
import { agentRoutes } from "./agent-routes.js";
import { pageRoutes } from "./page-routes.js";
import { notificationRoutes } from "./workspace-notifications.js";
import { startDashboardRuntime } from "./dashboard-runtime.js";
import type { RouteContext, RouteHandler } from "./dashboard-http.js";
import { upgradeExistingAgents } from "../state/agent-snapshot.js";
import { upgradeFinanceHistory } from "../manual-finance.js";
import { connectivityRoutes } from "./connectivity.js";
import { systemNetwork, type Network } from "../network-path.js";
import { acquireHostAuthority, acquireDashboardAuthority } from "../host-authority.js";
import Database from "better-sqlite3";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import fs from "node:fs";
import { requireExecutionHost } from "../state/fleet-state.js";

export function createDashboardServer(network?: Network, intakeDelivery?: IntakeDelivery) {
  requireExecutionHost();
  const releaseAuthority = acquireHostAuthority();
  let dashboardLock: Database.Database | undefined;
  try {
    fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
    dashboardLock = new Database(join(fleetDirectory(), "dashboard.lock.db"), { timeout: 0 });
    dashboardLock.exec("BEGIN DEFERRED");
    dashboardLock.prepare("SELECT name FROM sqlite_schema").all();
  } catch (error) {
    dashboardLock?.close();
    releaseAuthority();
    throw error;
  }
  try { upgradeFinanceHistory(); } catch { console.warn("Finance history unavailable. Check the local finance database."); }
  const pendingUpgrades = upgradeExistingAgents();
  const sandbox = checkoutSandbox();
  const intake = customerIntakePilot(intakeDelivery);
  const products = productRoutes();
  const routes: RouteHandler[] = [products.owner, intake.owner, agentMailRoutes, operatingExpenseRoutes, agentScreenRoutes, notificationRoutes, conversationRoutes, connectionRoutes, jobRoutes, context => commerceRoutes(context, sandbox), agentRoutes];
  async function handleRequest(context: RouteContext) {
    for (const route of routes) if (await route(context) !== false) return;
    await pageRoutes(context);
  }
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://127.0.0.1");
    void handleRequest({ request, response, pathname, searchParams });
  });
  routes.unshift(connectivityRoutes(server, network));
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    dashboardLock?.close(); releaseAuthority();
  };
  server.once("close", release);
  server.once("error", release);
  server.once("close", sandbox.close);
  server.once("close", intake.close);
  server.once("close", products.close);
  startDashboardRuntime(server, pendingUpgrades);
  return server;
}

export function dashboardLaunchUrl(origin: string): string {
  return firstChatGptSignInUrl(origin, agentIds().length ? "/settings#connections" : "/agents/new/chief-of-staff") ?? origin;
}

export async function startDashboardServer(port = Number(process.env.PORT ?? 4173)): Promise<void> {
  const releaseRemote = await acquireDashboardAuthority();
  let server: ReturnType<typeof createDashboardServer>;
  try { server = createDashboardServer(systemNetwork); }
  catch (error) { await releaseRemote(); throw error; }
  server.once("close", () => { void releaseRemote(); });
  server.once("error", () => { void releaseRemote(); });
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
      console.log(`Archipelago dashboard ready at ${url}`);
      if (process.platform === "darwin" && process.env.ARCHIPELAGO_OPEN_BROWSER === "1" && !process.env.ARCHIPELAGO_FIXTURE_URL) {
        const browser = spawn("/usr/bin/open", [dashboardLaunchUrl(url)], { stdio: "ignore" });
        browser.on("error", () => {});
        browser.unref();
      }
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void startDashboardServer().catch(error => { console.error(error); process.exitCode = 1; });
}
