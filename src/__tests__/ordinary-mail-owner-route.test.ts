import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { request as httpRequest } from "node:http";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { chromium, webkit } from "playwright";
import { agentDirectory, createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { beginOrdinarySend, reserveOrdinaryIntent } from "../state/ordinary-mail.js";
import { createDashboardServer } from "../dashboard/server.js";

const homes: string[] = [];
const servers: ReturnType<typeof createDashboardServer>[] = [];
const originalFetch = globalThis.fetch;
const providerCalls: string[] = [];
const projectionChildren = new Set<ChildProcess>();
vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") providerCalls.push(url.origin + url.pathname);
  return originalFetch(input, init);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const child of projectionChildren) {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
    }
  }
  projectionChildren.clear();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
  providerCalls.length = 0;
});

function readProjectionInNewProcess(home: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL("./fixtures/ordinary-mail-owner-projection-child.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"], silent: true,
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        ARCHIPELAGO_HOME: home,
        ARCHIPELAGO_ALLOW_PAID: "0",
        NODE_ENV: "test",
        TMPDIR: os.tmpdir(),
      },
    });
    projectionChildren.add(child);
    child.stdout?.resume();
    child.stderr?.resume();
    const timer = setTimeout(() => reject(new Error("Timed out waiting for child owner projection.")), 15_000);
    child.on("message", (value: unknown) => {
      const result = value as Record<string, unknown>;
      if (result.type === "error") { clearTimeout(timer); reject(new Error(String(result.error))); }
      if (result.type === "projection") { clearTimeout(timer); resolve(result); }
    });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => {
      if (code !== 0) { clearTimeout(timer); reject(new Error(`Projection child exited with ${code}.`)); }
    });
  });
}

function requestWithHost(origin: string, host: string): Promise<number> {
  const url = new URL(origin + "/api/inbox/ordinary-mail");
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: url.hostname, port: Number(url.port), path: url.pathname, headers: { host } }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.once("error", reject);
    request.end();
  });
}

async function start() {
  const server = createDashboardServer();
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address.");
  return `http://127.0.0.1:${address.port}`;
}

it("shows unconfirmed ordinary Gmail sends with redacted evidence and a stable safe job review across reads and restart", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ordinary-mail-owner-review-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  await createConfiguredAgent({ id: "alpha", name: "Alex", instructions: "Fixture owner review", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(agentDirectory("alpha")));
  let jobId: string;
  try { jobId = new JobStore(db.raw).enqueue("Review the recorded Gmail send outcome."); }
  finally { db.close(); }

  const conversationId = randomUUID();
  const draftId = randomUUID();
  const scope = { agentId: "alpha", conversationId, jobId };
  const mailbox = "private-owner@example.net";
  const recipient = "private-recipient@example.net";
  const subject = "Private delivery subject";
  const body = "Private delivery body";
  const attempt = beginOrdinarySend(scope, mailbox, draftId);
  const intent = reserveOrdinaryIntent({ scope, mailbox,
    draft: { id: draftId, to: recipient, subject, body, threadId: null, jobId },
    ownerTaskAt: Date.now(), anchor: null, priorMessageIds: [], attempt });

  const firstOrigin = await start();
  const first = await (await fetch(firstOrigin + "/api/inbox/ordinary-mail")).json();
  expect(first.items).toMatchObject([{
    agentId: "alpha", agentName: "Alex", intentId: draftId, jobId,
    cause: "ordinary-mail-unconfirmed", affected: [
      { kind: "effect", id: draftId }, { kind: "job", id: jobId },
    ],
    risk: expect.stringContaining("Do not resend"),
    authority: expect.stringContaining("reconciliation only"),
    evidenceNeeded: expect.stringContaining("matching sent-message receipt"),
    action: { href: `/jobs/alpha/${encodeURIComponent(jobId)}` },
  }]);
  const decision = first.items[0];
  expect(JSON.stringify(first)).not.toContain(mailbox);
  expect(JSON.stringify(first)).not.toContain(recipient);
  expect(JSON.stringify(first)).not.toContain(subject);
  expect(JSON.stringify(first)).not.toContain(body);

  const second = await (await fetch(firstOrigin + "/api/inbox/ordinary-mail")).json();
  expect(second.items[0].id).toBe(decision.id);
  expect(second.items[0].sourceIds).toEqual(decision.sourceIds);
  const ordinary = new Database(path.join(home, "ordinary-mail.db"));
  try {
    expect(ordinary.prepare("SELECT status FROM ordinary_send_intents WHERE id=?").pluck().get(draftId)).toBe("pending");
    expect(ordinary.prepare("SELECT COUNT(*) FROM ordinary_send_attempts WHERE intentId=?").pluck().get(draftId)).toBe(1);
  } finally { ordinary.close(); }
  expect(providerCalls).toEqual([]);

  await new Promise<void>(resolve => {
    const server = servers[0]!;
    server.close(() => resolve());
    server.closeAllConnections();
  });
  servers.splice(0, 1);
  const restartedOrigin = await start();
  const afterRestart = await (await fetch(restartedOrigin + "/api/inbox/ordinary-mail")).json();
  expect(afterRestart.items[0].id).toBe(decision.id);
  expect(afterRestart.items[0].intentId).toBe(draftId);
  expect(afterRestart.items[0].action.href).toBe(`/jobs/alpha/${encodeURIComponent(jobId)}`);
  expect(providerCalls).toEqual([]);

  const childResult = await readProjectionInNewProcess(home) as {
    payload: { items: Array<Record<string, unknown>> };
    externalNetworkBlocked: boolean;
    deniedNonLocalFetches: string[];
  };
  const afterProcessRestart = childResult.payload;
  expect(afterProcessRestart.items).toHaveLength(1);
  expect(afterProcessRestart.items[0]).toMatchObject({
    id: decision.id, intentId: draftId, jobId,
    affected: [{ kind: "effect", id: draftId }, { kind: "job", id: jobId }],
    sourceIds: decision.sourceIds,
    action: { href: `/jobs/alpha/${encodeURIComponent(jobId)}` },
  });
  expect(JSON.stringify(afterProcessRestart)).not.toContain(mailbox);
  expect(JSON.stringify(afterProcessRestart)).not.toContain(recipient);
  expect(JSON.stringify(afterProcessRestart)).not.toContain(subject);
  expect(JSON.stringify(afterProcessRestart)).not.toContain(body);
  const pendingAfterProcessRestart = new Database(path.join(home, "ordinary-mail.db"));
  try {
    expect(pendingAfterProcessRestart.prepare("SELECT status FROM ordinary_send_intents WHERE id=?").pluck().get(draftId)).toBe("pending");
    expect(pendingAfterProcessRestart.prepare("SELECT COUNT(*) FROM ordinary_send_attempts WHERE intentId=?").pluck().get(draftId)).toBe(1);
  } finally { pendingAfterProcessRestart.close(); }
  expect(childResult.externalNetworkBlocked).toBe(true);
  expect(childResult.deniedNonLocalFetches).toEqual(["https://owner-projection-network-guard.invalid/probe"]);
  expect(providerCalls).toEqual([]);

  expect((await fetch(restartedOrigin + "/api/inbox/ordinary-mail", { method: "POST" })).status).toBe(405);
  expect(await requestWithHost(restartedOrigin, "remote.invalid")).toBe(403);

  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 320, height: 844 }, reducedMotion: "reduce" });
      await page.goto(restartedOrigin + "/inbox?group=mail");
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => window.archipelagoTheme.setPreference(value), theme);
        await page.getByText("Gmail send · Alex · outcome unconfirmed", { exact: true }).waitFor();
        await page.getByText("Do not resend while this exact send outcome is unknown.", { exact: true }).waitFor();
        expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        const link = page.getByRole("link", { name: /Gmail send · Alex/ });
        await link.focus();
        await page.keyboard.press("Enter");
        await page.waitForURL(restartedOrigin + `/jobs/alpha/${encodeURIComponent(jobId)}`);
        if (theme === "light") await page.goto(restartedOrigin + "/inbox?group=mail");
      }
      await page.close();
    } finally { await browser.close(); }
  }
});
