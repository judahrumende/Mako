import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { checkCredential } from "../inference/credentials.js";
import { addSalesLead, claimSalesMail, defaultSalesDraft, finishSalesMail, qualifySalesLead, salesLead } from "../sales.js";
import { withFinance } from "../manual-finance.js";
import { createDashboardServer } from "../dashboard/server.js";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { growthReviewPrompt } from "../commerce/growth-service.js";
import { fleetPaused, pauseFleet } from "../state/fleet-state.js";
import { work } from "../agent/worker.js";

const servers = new Set<ReturnType<typeof createDashboardServer>>();
let home: string;

async function close() {
  for (const server of servers) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    servers.delete(server);
  }
}

afterEach(async () => {
  await close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

function fixture(notifications = true) {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "connection-"));
  vi.stubEnv("ARCHIPELAGO_HOME", path.join(home, "fleet"));
  fs.mkdirSync(path.join(home, "fleet"));
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "http://127.0.0.1:1");
  let connected = false;
  const alerts: Array<() => void> = [];
  const watchers = new Set<() => void>();
  let disconnectAtReview = false;
  async function start() {
    const server = createDashboardServer({
      online() {
        if (disconnectAtReview) {
          disconnectAtReview = false;
          connected = false;
          return true;
        }
        return connected;
      },
      watch(change: () => void) {
        watchers.add(change);
        return () => watchers.delete(change);
      },
      notify(resume: () => void) {
        if (!notifications) throw new Error("Notifications denied");
        alerts.push(resume);
      },
    });
    servers.add(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    const origin = `http://127.0.0.1:${address.port}`;
    const url = `${origin}/api/connectivity`;
    return {
      origin,
      status: async () => (await fetch(url)).json(),
      resume: (outage: string) => fetch(url, { method: "POST", body: JSON.stringify({ outage }),
        headers: { Origin: origin, "Content-Type": "application/json" } }),
    };
  }
  return { alerts, start, loseDuringReview() { disconnectAtReview = true; }, change(online: boolean) {
    connected = online;
    for (const change of watchers) change();
  } };
}

it("keeps online jobs queued while a permitted local review finishes, then uses the original job", async () => {
  const network = fixture();
  const app = await network.start();
  const id = "chief-of-staff";
  await createConfiguredAgent({ id, name: "Chief", instructions: "Review", openRouterKey: "fixture" });
  const local = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input).startsWith(app.origin)) return local(input, init);
    calls++;
    return Response.json({ id: "fixture", model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      choices: [{ finish_reason: "stop", message: { content: "Confirmed draft." } }] });
  });
  const db = createDatabase(stateFile(agentDirectory(id)));
  try {
    const jobs = new JobStore(db.raw);
    const online = jobs.enqueue("Draft a brief.", Date.now() - 100);
    const offline = jobs.enqueueOnce("sales-local", growthReviewPrompt);
    expect(await work(id)).toMatchObject({ jobId: offline, state: "succeeded" });
    expect(jobs.get(online)).toMatchObject({ state: "queued", attempts: 0 });
    network.change(true);
    expect((await work(id)).state).toBe("idle");
    expect(calls).toBe(0);
    expect((await app.resume((await app.status()).outage)).status).toBe(200);
    expect(await work(id)).toMatchObject({ jobId: online, state: "succeeded" });
    expect(calls).toBe(1);
  } finally { db.close(); }
});

it("invalidates a notification if the network drops during revalidation", async () => {
  const network = fixture();
  const app = await network.start();
  network.change(true);
  const { outage } = await app.status();
  network.loseDuringReview();
  expect((await app.resume(outage)).status).toBe(409);
  expect((await app.status()).state).toBe("offline");
  network.change(true);
  expect((await app.resume(outage)).status).toBe(409);
});

it("reports the network blocker for online capabilities but not local settlement", async () => {
  const network = fixture();
  const app = await network.start();
  const read = async () => (await (await fetch(`${app.origin}/api/workspace-readiness`)).json()).capabilities;
  const offline = await read();
  const blocker = expect.objectContaining({ source: "Connectivity", href: "/workspace" });
  for (const key of ["research", "contact", "delivery"]) expect(offline[key].checks).toContainEqual(blocker);
  expect(offline.settlement.checks).not.toContainEqual(blocker);
  network.change(true);
  expect((await read()).research.checks).toContainEqual(expect.objectContaining({ reason: "Waiting for Continue." }));
});

it("preserves an interrupted provider charge and the agent review after a restart", async () => {
  const network = fixture();
  network.change(true);
  await network.start();
  await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(agentDirectory("alpha")));
  const jobId = new JobStore(db.raw).enqueue("Draft a brief");
  db.close();
  let attempts = 0;
  vi.stubGlobal("fetch", async () => {
    attempts++;
    network.change(false);
    throw new Error("Connection lost during generation");
  });
  expect(await work("alpha")).toMatchObject({ jobId, state: "needs_review" });
  vi.unstubAllGlobals();
  await close();
  network.change(true);
  const app = await network.start();
  const response = await app.resume((await app.status()).outage);
  expect(await response.json()).toMatchObject({ review: { pendingJobs: 1, pausedAgents: 1 } });
  vi.stubGlobal("fetch", async () => { attempts++; return new Response(null, { status: 503 }); });
  expect((await work("alpha")).state).toBe("idle");
  expect(attempts).toBe(1);
});

it("rechecks the latest mandate and available money, not the amounts at disconnection", async () => {
  const network = fixture();
  const app = await network.start();
  withFinance(finance => finance.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  network.change(true);
  const { outage } = await app.status();
  const confirmation = await fetch(`${app.origin}/api/operating-mandate`, {
    method: "POST", headers: { Origin: app.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true, expectedRevision: 0, policyVersion: 3, terms: {
      research: false, supplierAudits: false, manageTeams: false, customerReplies: false,
      openAi: false, tavily: false, agentMail: false, inboundOnly: true,
      monthlyAudCents: 1000, monthlyUsdCents: 0, reserveAudCents: 2000, growthPercent: 0,
    } }),
  });
  expect(confirmation.status).toBe(200);
  expect(await (await app.resume(outage)).json()).toMatchObject({
    review: { mandateRevision: 1, availableCents: 0, remainingUsdNanos: 0 },
  });
});

it("rejects a backed-up outage on another host", async () => {
  const network = fixture();
  const app = await network.start();
  network.change(true);
  const { outage } = await app.status();
  await close();
  const restored = path.join(home, "copy");
  const backup = path.join(home, "backup");
  execFileSync(process.execPath, ["scripts/backup-restore.mjs", "backup-fleet", path.join(home, "fleet"), backup]);
  execFileSync(process.execPath, ["scripts/backup-restore.mjs", "restore-fleet", backup, restored]);
  vi.stubEnv("ARCHIPELAGO_HOME", restored);
  const copy = await network.start();
  expect((await copy.status()).state).toBe("inactive");
  expect((await copy.resume(outage)).status).toBe(409);
});

it.each([chromium, webkit])("offers keyboard Continue on Home and Live when notifications are denied", async engine => {
  const network = fixture(false);
  const app = await network.start();
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 600 } });
    page.setDefaultTimeout(7000);
    await page.route("**/*", route => route.request().url().startsWith(`${app.origin}/`) ? route.continue() : route.abort());
    for (const route of ["/workspace", "/live"]) {
      network.change(false);
      await page.goto(app.origin + route);
      await page.getByText("Offline", { exact: true }).waitFor();
      const button = page.getByRole("button", { name: "Continue", exact: true });
      expect(await button.isVisible()).toBe(false);
      network.change(true);
      await button.waitFor();
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => localStorage.setItem("archipelago.theme", value), theme);
        await page.reload();
        await button.waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await button.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Connectivity pause cleared.", { exact: true }).waitFor();
      expect((await app.status()).state).toBe("online");
      if (route === "/workspace") {
        await createConfiguredAgent({ id: "alpha", name: "Alpha", instructions: "Draft", openRouterKey: "fixture" });
      }
    }
    await page.route("**/api/connectivity", route => route.fulfill({ status: 503, json: {} }));
    await page.reload();
    await page.getByText("Connection status unavailable", { exact: true }).waitFor();
  } finally { await browser.close(); }
}, 60_000);

it("only accepts Continue once on the active host for the current restored connection", async () => {
  const network = fixture();
  const app = await network.start();
  expect(await app.status()).toMatchObject({ state: "offline" });
  network.change(true);
  const first = await app.status();
  expect(first.state).toBe("awaiting");
  network.change(false);
  network.alerts[0]();
  expect((await app.resume(first.outage)).status).toBe(409);
  network.change(true);
  const second = await app.status();
  expect(second.outage).not.toBe(first.outage);
  network.alerts[0]();
  expect((await app.resume(first.outage)).status).toBe(409);
  await close();
  const restarted = await network.start();
  const secondary = await network.start();
  expect(await restarted.status()).toEqual(second);
  expect((await secondary.resume(second.outage)).status).toBe(409);
  pauseFleet(true);
  const responses = await Promise.all([restarted.resume(second.outage), restarted.resume(second.outage)]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect(fleetPaused()).toBe(true);
  expect((await restarted.status()).state).toBe("online");
  network.change(false);
  network.change(true);
  network.alerts.at(-1)?.();
  expect((await restarted.status()).state).toBe("online");
  expect(fleetPaused()).toBe(true);
});

it("isolates a provider outage, defers probes and mail, and retains an ambiguous send through Continue", async () => {
  const network = fixture();
  network.change(true);
  const app = await network.start();
  let calls = 0;
  const unavailable = async () => {
    calls++;
    return new Response(null, { status: 503 });
  };
  await expect(checkCredential("test", unavailable)).rejects.toThrow(/503/);
  expect((await app.status()).state).toBe("online");
  const { lead } = addSalesLead({ organization: "Buyer", sourceUrl: "https://buyer.example.org", evidence: "Requested audit" });
  qualifySalesLead(lead.id, "buyer@example.org", "Requested an offer");
  const draft = defaultSalesDraft(lead.id);
  const mail = claimSalesMail(draft.id, "owner@example.org", true);
  mail.beforeSend();
  network.change(false);
  await expect(checkCredential("test", unavailable)).rejects.toThrow(/paused/i);
  expect(mail.beforeSend).toThrow(/paused/i);
  finishSalesMail(mail.id);
  network.change(true);
  await expect(checkCredential("test", unavailable)).rejects.toThrow(/paused/i);
  expect(calls).toBe(1);
  const outage = (await app.status()).outage;
  const response = await app.resume(outage);
  expect(await response.json()).toMatchObject({ state: "online", review: { pendingMail: 1 } });
  expect(salesLead(lead.id).messages[0].state).toBe("unconfirmed");
  expect(() => claimSalesMail(mail.id, "owner@example.org", true)).toThrow();
  await expect(checkCredential("test", unavailable)).rejects.toThrow(/503/);
  expect(calls).toBe(2);
});
