import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserForJob, browserControl, browserInput, captureBrowserFrame, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";
import { approveBrowserRegistration } from "../browser/records.js";
import type { BrowserTransport } from "../browser/network.js";

const previous = process.env.ARCHIPELAGO_HOME;
let home: string | undefined;
let scope: { agentId: string; jobId: string } | undefined;
afterEach(async () => {
  if (scope) await closeBrowserForJob(scope);
  if (previous === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = previous;
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

describe("private browser runtime", () => {
  it("submits an approved registration once and pauses for owner control", async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "arch-browser-"));
    process.env.ARCHIPELAGO_HOME = home;
    scope = { agentId: "worker-one", jobId: "job-one" };
    let submissions = 0;
    const transport: BrowserTransport = async request => {
      if (request.method === "POST") submissions++;
      return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(request.method === "POST"
        ? "<h1>Registration complete</h1>"
        : '<h1>Register</h1><form method="post" action="/register"><input name="name"><button>Register</button></form>') };
    };
    const task = "Register a free account at https://example.com/";
    await browserForJob(scope, task, () => {}, transport);
    const navigate = await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
    expect(navigate).toContain("Register");
    const grantId = approveBrowserRegistration(scope, "https://example.com/register");
    await performBrowserAction(scope, task, () => {}, { action: "submit", index: 1, grantId });
    expect(submissions).toBe(1);
    await performBrowserAction(scope, task, () => {}, { action: "submit", index: 1, grantId });
    expect(submissions).toBe(1);
    const view = readBrowserView(scope.agentId);
    const viewScope = { ...scope, generation: view.generation };
    await browserControl(viewScope, "takeover");
    expect(readBrowserView(scope.agentId).control).toBe("owner");
    await browserControl(viewScope, "disconnect");
    await expect(browserInput(viewScope, { type: "click", x: 1, y: 1 })).rejects.toThrow();
    await browserControl(viewScope, "takeover");
    await browserControl(viewScope, "handback");
    expect(readBrowserView(scope.agentId).control).toBe("agent");
  }, 60000);
});

it("keeps at most three scoped tabs and fences old viewer generations", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "arch-browser-tabs-"));
  process.env.ARCHIPELAGO_HOME = home;
  scope = { agentId: "worker-one", jobId: "tabs-job" };
  const task = "Inspect https://example.com/";
  const transport: BrowserTransport = async () => ({
    status: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<h1>Example</h1>"),
  });
  await browserForJob(scope, task, () => {}, transport);
  await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
  const first = readBrowserView(scope.agentId);
  await performBrowserAction(scope, task, () => {}, { action: "tab-new", url: "https://example.com/second" });
  const second = readBrowserView(scope.agentId);
  expect(second.tabs).toHaveLength(2);
  expect(second.generation).not.toBe(first.generation);
  await expect(browserInput({ ...scope, generation: first.generation }, { type: "click", x: 1, y: 1 })).rejects.toThrow();
  await performBrowserAction(scope, task, () => {}, { action: "tab-new", url: "https://example.com/third" });
  expect(readBrowserView(scope.agentId).tabs).toHaveLength(3);
  expect(await performBrowserAction(scope, task, () => {}, { action: "tab-new" })).toContain("limit");
  await performBrowserAction(scope, task, () => {}, { action: "tab-switch", index: 0 });
  expect(readBrowserView(scope.agentId).tabs?.[0]?.active).toBe(true);
  await performBrowserAction(scope, task, () => {}, { action: "tab-close", index: 1 });
  expect(readBrowserView(scope.agentId).tabs).toHaveLength(2);
}, 60000);

it("supports a lower tab limit for capacity tests without raising the production ceiling", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "arch-browser-tab-limit-"));
  process.env.ARCHIPELAGO_HOME = home;
  scope = { agentId: "worker-one", jobId: "limited-tabs" };
  const task = "Inspect https://example.com/";
  const transport: BrowserTransport = async () => ({
    status: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<h1>Example</h1>"),
  });
  await browserForJob(scope, task, () => {}, transport, { tabLimit: 2 });
  await performBrowserAction(scope, task, () => {}, { action: "tab-new", url: "https://example.com/" });
  expect(await performBrowserAction(scope, task, () => {}, { action: "tab-new" })).toContain("limit");
  expect(readBrowserView(scope.agentId).tabs).toHaveLength(2);
  expect(await performBrowserAction(scope, task, () => {}, { action: "tab-new", url: "https://other.example/" })).toContain("limit");
}, 60000);

it("does not display owner control while an agent navigation is in flight", async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "arch-browser-takeover-"));
  process.env.ARCHIPELAGO_HOME = home;
  scope = { agentId: "worker-one", jobId: "takeover-job" };
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const transport: BrowserTransport = async () => {
    entered();
    await gate;
    return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<h1>Example</h1>") };
  };
  const task = "Inspect https://example.com/";
  await browserForJob(scope, task, () => {}, transport);
  const view = readBrowserView(scope.agentId);
  const navigation = performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
  await started;
  const takeover = browserControl({ ...scope, generation: view.generation }, "takeover").catch(error => error as Error);
  try { expect(readBrowserView(scope.agentId).control).toBe("agent"); }
  finally { resume(); }
  await navigation;
  // Navigation changes the viewer generation, so the stale request is rejected.
  expect(await takeover).toBeInstanceOf(Error);
  const refreshed = readBrowserView(scope.agentId);
  expect((await browserControl({ ...scope, generation: refreshed.generation }, "takeover")).control).toBe("owner");
}, 60000);
