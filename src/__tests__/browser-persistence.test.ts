import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { browserForJob, captureBrowserFrame, closeBrowserForJob, performBrowserAction, readBrowserView } from "../browser/agent-browser.js";
import type { BrowserTransport } from "../browser/network.js";

it("releases an idle slot, preserves one agent's sign-in across relaunch and keeps peers out", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "browser-restart-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const alpha = { agentId: "alpha", jobId: "work" };
  const beta = { agentId: "beta", jobId: "other" };
  const url = "https://example.com/catalogue";
  const requests: string[] = [];
  const site: BrowserTransport = async request => {
    const authenticated = request.headers.cookie?.includes("member=alpha");
    requests.push(authenticated ? "member" : "visitor");
    const headers: Record<string, string> = { "content-type": "text/html" };
    if (requests.length === 1) headers["set-cookie"] = "member=alpha; Max-Age=600; HttpOnly; Secure; SameSite=Strict; Path=/";
    return { status: 200, headers, body: Buffer.from(authenticated ? "<h1>Private catalogue</h1>" : "<h1>Public catalogue</h1>") };
  };
  const active = () => {};
  const visit = { action: "navigate", url } as const;
  try {
    const original = await browserForJob(alpha, url, active, site);
    expect(await performBrowserAction(alpha, url, active, visit)).toContain("Public catalogue");
    expect((await original.context.cookies()).map(c => c.name)).toContain("member");
    const old = readBrowserView("alpha");
    const waiting = browserForJob(beta, url, active, site);
    await vi.waitFor(() => expect(readBrowserView("beta").status).toBe("queued"));
    await waiting;
    expect(readBrowserView("alpha").status).toBe("idle");
    await expect(captureBrowserFrame({ ...alpha, generation: old.generation })).rejects.toThrow();
    expect(await performBrowserAction(beta, url, active, visit)).toContain("Public catalogue");
    await closeBrowserForJob(beta);
    const relaunched = await browserForJob(alpha, url, active, site);
    expect((await relaunched.context.cookies()).map(c => c.name)).toContain("member");
    expect(await performBrowserAction(alpha, url, active, { action: "inspect" })).toContain("Private catalogue");
    expect(requests).toContain("member");
  } finally {
    await closeBrowserForJob(alpha);
    await closeBrowserForJob(beta);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 50_000);
