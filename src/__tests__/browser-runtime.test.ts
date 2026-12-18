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
