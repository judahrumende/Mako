import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended } from "../local-config.js";
import { privateWrite } from "../inference/chatgpt-session.js";
import { withFinance } from "../manual-finance.js";
import { decideOperation } from "../commerce/commercial-mandate.js";
import { commercialReadiness, confirmCommercialReadiness } from "../commerce/commercial-readiness.js";
import { commercialLaunchClock } from "../commerce/commercial-launch-clock.js";
import { restartSalesDemandTest } from "../sales.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

const day = 86_400_000;

function runFreshProcess(source: string, home: string, start: number) {
  return execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, ARCHIPELAGO_HOME: home, OWNER_CLOCK_TEST_START: String(start) },
  }).trim();
}

it("keeps the original Owner payout launch and Day 7 deadline after a fresh OS process reads the route", async () => {
  const home = mkdtempSync(join(tmpdir(), "owner-clock-restart-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN", undefined);
  const start = Date.now();

  try {
    const dir = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Draft", openRouterKey: "fixture" });
    const file = join(dir, "agent.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), providerChain: ["chatgpt", "openai"], unattended: false }));
    setUnattended(dir, { monthlyLimitNanos: 100_000_000, maxRequestNanos: 2_000_000 });
    privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
    privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture", clientSecret: "fixture", accessToken: "fixture",
      refreshToken: "fixture", expiresAt: start + 3_600_000, email: "seller@example.invalid" }));
    withFinance(finance => {
      finance.saveBank({ name: "Fixture", bsb: "123456", accountNumber: "123456789" });
      finance.saveBudget({ seedCents: 2_000, reserveCents: 1_000, reinvestPercent: 50, minimumReturnPercent: 200 });
      finance.saveBusinessIdentity({ name: "Fixture", abn: "51824753556", contact: "seller@example.invalid", gst: "not-registered", approved: true });
    });
    selectServices(["csv-cleanup"], 0, catalogueRevision, true);
    restartSalesDemandTest({ hypothesis: "Fixture CSV cleanup", channel: "introductions", serviceOnly: true, approved: true });

    // This Owner payout launch predates readiness. It must remain independent of
    // the later commercial-readiness launch created by the scheduler process.
    const ownerLaunch = start - 1_000;
    decideOperation(true, 0, true, ownerLaunch);
    for (const item of commercialReadiness(start).items) {
      confirmCommercialReadiness(item.id, "Isolated fixture review of " + item.id, true, start);
    }
    expect(commercialLaunchClock(start).launch).toBeNull();

    const scheduler = runFreshProcess(`
      import { commercialTick } from "./src/dashboard/commercial-operation.ts";
      import { commercialLaunchClock } from "./src/commerce/commercial-launch-clock.ts";
      const now = Number(process.env.OWNER_CLOCK_TEST_START);
      await commercialTick(now);
      process.stdout.write(JSON.stringify({ acquisitionLaunch: commercialLaunchClock(now).launch }));
    `, home, start);
    expect(JSON.parse(scheduler)).toEqual({ acquisitionLaunch: start });

    // This second Node process serves the same Owner route handler the dashboard
    // uses, without starting background runtime work or contacting any provider.
    const routeRead = runFreshProcess(`
      import { createServer } from "node:http";
      import { commercialRoute } from "./src/dashboard/commercial-operation.ts";
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        void commercialRoute({ request, response, pathname: url.pathname, searchParams: url.searchParams })
          .then(handled => { if (handled === false) { response.statusCode = 404; response.end(); } })
          .catch(() => { response.statusCode = 500; response.end(); });
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing local address");
        const response = await fetch("http://127.0.0.1:" + address.port + "/api/commercial-operation/clock");
        if (!response.ok) throw new Error("Owner clock route returned " + response.status);
        process.stdout.write(JSON.stringify(await response.json()));
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    `, home, start);

    const status = JSON.parse(routeRead);
    expect(status).toMatchObject({
      launch: ownerLaunch,
      commercialClock: { launch: start },
      progress: { clock: { deadline: ownerLaunch + 7 * day } },
    });
    expect(status.progress.clock.milestones[0]).toMatchObject({
      deadline: ownerLaunch + 7 * day,
      targetCents: 100_000,
    });
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
