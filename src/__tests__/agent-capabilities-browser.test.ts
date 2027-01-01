import { expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { createBrowserFixture } from "../../scripts/verification-fixture.mjs";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { agentDirectory } from "../fleet-paths.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { createDashboardServer } from "../dashboard/server.js";
import { runDueCapabilityAssessment } from "../commerce/agent-capability-scheduler.js";
import type { CapabilityScope } from "../commerce/agent-capabilities.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => undefined }));

it.each([["chromium", chromium], ["webkit", webkit]] as const)(
  "renders read-only Agent capabilities across themes, narrow widths and keyboard navigation in %s",
  async (_engine, launcher) => {
    const priorFetch = globalThis.fetch;
    const priorHome = process.env.ARCHIPELAGO_HOME;
    const priorPaid = process.env.ARCHIPELAGO_ALLOW_PAID;
    const priorFixture = process.env.ARCHIPELAGO_FIXTURE_URL;
    const fixture = await createBrowserFixture({ prefix: "mako-544-capability-browser-", allowPaid: "0" });
    try {
      // The disposable home, unpaid state and network guard are in place before the server exists.
      await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Review scoped work.", openRouterKey: "fixture" });
      const db = createDatabase(stateFile(agentDirectory("alpha")));
      try {
        const scope: CapabilityScope = {
          agentId: "alpha", businessId: "shop", task: "customer:respond", capabilityVersion: "business-work-v1",
          riskClass: "customer", policyVersion: "policy-v1", dataRevision: "revision-1", route: "business-work",
          provider: "openrouter", model: "z-ai/glm-5.3-flash",
        };
        new JobStore(db.raw).enqueueOnce("commercial-work-capability-review-1", "Review one scoped customer reply.", undefined, {
          capabilityScope: scope,
        });
        let candidateCalls = 0;
        const held = await runDueCapabilityAssessment(db.raw, {
          origin: "fixture",
          remainingApprovedNanos: () => 10_000_000,
          reserve: async maximumNanos => ({ id: "must-not-reserve", billingKind: "cash", reservedNanos: maximumNanos,
            estimatedNanos: maximumNanos, tokensReserved: null }),
          candidate: async () => { candidateCalls++; return "must not be requested"; },
        });
        expect(held).toMatchObject({ kind: "held", reason: expect.stringMatching(/trusted signed corpus/) });
        expect(candidateCalls).toBe(0);
      } finally { db.close(); }
      const server = createDashboardServer({ disableBackgroundRuntime: true });
      const origin = await fixture.listen(server);
      await fixture.launchBrowser(launcher, { headless: true });
      for (const theme of ["light", "dark"] as const) {
        for (const width of [320, 1440] as const) {
          const context = await fixture.newContext(origin, {
            viewport: { width, height: 844 }, colorScheme: theme, reducedMotion: "reduce",
          });
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          const errors: string[] = [];
          page.on("pageerror", error => errors.push(error.message));
          await page.goto(`${origin}/agents/alpha?tab=capabilities&theme=${theme}`, { waitUntil: "domcontentloaded" });
          const tab = page.getByRole("link", { name: "Capabilities", exact: true });
          expect(await tab.getAttribute("aria-current")).toBe("page");
          await page.locator("#agent-capabilities").getByText("customer:respond", { exact: true }).waitFor();
          const capabilities = await page.locator("#agent-capabilities").innerText();
          expect(capabilities).toContain("private");
          expect(capabilities).toContain("Qualification cases 0/0 passed · 0 regression · 0 sealed");
          expect(capabilities).toContain("Next reassessment");
          expect(capabilities).toContain("trusted signed corpus is not available");
          expect(await page.locator("#agent-capabilities").innerText()).toContain("Read only");
          expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
          expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          await tab.focus();
          await page.keyboard.press("Enter");
          expect(await tab.getAttribute("aria-current")).toBe("page");
          expect(errors).toEqual([]);
          expect(await page.locator("#agent-capabilities a, #agent-capabilities button").count()).toBe(0);
          await context.close();
        }
      }
    } finally {
      await fixture.dispose();
      globalThis.fetch = priorFetch;
      if (priorHome === undefined) delete process.env.ARCHIPELAGO_HOME; else process.env.ARCHIPELAGO_HOME = priorHome;
      if (priorPaid === undefined) delete process.env.ARCHIPELAGO_ALLOW_PAID; else process.env.ARCHIPELAGO_ALLOW_PAID = priorPaid;
      if (priorFixture === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL; else process.env.ARCHIPELAGO_FIXTURE_URL = priorFixture;
      vi.unstubAllEnvs();
    }
  },
  60_000,
);
