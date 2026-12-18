import { expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const account = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../agent/agent-credentials.js", async original => ({
  ...await original<typeof import("../agent/agent-credentials.js")>(),
  useVerifiedAgentAccount: async (agent: string, origin: string, job: string, use: (email: string, password: string) => Promise<void>) => {
    expect([agent, origin, job]).toEqual(["alpha", "https://example.com", "login-job"]);
    account.calls++;
    await use("alpha@example.net", "fixture-password-very-private");
  },
}));
vi.mock("../operating-mandate.js", async original => ({
  ...await original<typeof import("../operating-mandate.js")>(), requireMandate: () => {},
}));
import { browserForJob, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";

it("submits only the explicitly authorized verified account to its exact login form", async () => {
  const previous = process.env.ARCHIPELAGO_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "browser-login-"));
  process.env.ARCHIPELAGO_HOME = home;
  const scope = { agentId: "alpha", jobId: "login-job" };
  const task = "Sign in to https://example.com/ and inspect the workspace.";
  const posts: { url: string; body: string }[] = [];
  try {
    await browserForJob(scope, task, () => {}, async request => {
      if (request.method === "POST") posts.push({ url: request.url, body: request.body!.toString() });
      return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(request.method === "POST"
        ? `<h1>Signed in</h1><a hidden>Sign out</a><script>setTimeout(() => document.querySelector("a").hidden = false, 350)</script>`
        : request.url.endsWith("/dashboard") ? "<h1>Workspace</h1><p>fixture-password-very-private alpha@example.net</p>" : '<form method="post" action="/login"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>') };
    });
    await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
    const denied = await performBrowserAction(scope, "Inspect https://example.com/", () => {}, { action: "sign-in", index: 2 });
    expect(denied).not.toContain("fixture-password");
    expect(posts).toHaveLength(0);
    const result = await performBrowserAction(scope, task, () => {}, { action: "sign-in", index: 2 });
    expect(result).not.toContain("fixture-password");
    expect(posts).toEqual([{ url: "https://example.com/login", body: "email=alpha%40example.net&password=fixture-password-very-private" }]);
    expect(readBrowserView("alpha").sensitive).toBe(true);
    expect(account.calls).toBe(1);
    const workspace = await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/dashboard" });
    expect(workspace).toContain("Workspace");
    expect(workspace).not.toContain("fixture-password-very-private");
    expect(workspace).not.toContain("alpha@example.net");
  } finally {
    await closeBrowserForJob(scope);
    if (previous === undefined) delete process.env.ARCHIPELAGO_HOME; else process.env.ARCHIPELAGO_HOME = previous;
    fs.rmSync(home, { recursive: true, force: true });
  }
}, 60000);
