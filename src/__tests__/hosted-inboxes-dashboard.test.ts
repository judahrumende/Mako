import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, webkit } from "playwright";
import { expect, it, vi } from "vitest";
import * as inboxes from "../integrations/agent-mail.js";
import { createDashboardServer } from "../dashboard/server.js";

it.each([chromium, webkit])("connects a hosted address provider without DNS or an inbox creation during setup", async engine => {
  const root = mkdtempSync(join(tmpdir(), "inbox-dashboard-"));
  vi.stubEnv("ARCHIPELAGO_HOME", root);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  const secrets = new Map<string,string>();
  const vault = { get: (k: string) => secrets.get(k), put: (k: string,v: string) => { secrets.set(k,v); }, remove: (k: string) => { secrets.delete(k); } };
  const calls: string[] = [];
  const provider = new inboxes.AgentMail({ vault, fetcher: async (url, opts) => {
    calls.push(String(opts?.method) + " " + url);
    return Response.json({ count: 0, inboxes: [] });
  } });
  vi.spyOn(inboxes, "agentMail").mockReturnValue(provider);
  const server = createDashboardServer();
  const browser = await engine.launch();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw Error("No dashboard");
    const origin = "http://127.0.0.1:" + address.port;
    const page = await browser.newPage({ viewport: { width: 320, height: 800 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    await page.goto(origin + "/settings#agent-inboxes", { waitUntil: "domcontentloaded" });
    const section = page.locator("#agent-inboxes");
    const input = section.getByLabel("AgentMail API key", { exact: true });
    await section.getByText(/Not connected/).waitFor();
    await input.fill("fixture-secret");
    const connect = section.getByRole("button", { name: "Connect hosted inboxes" });
    expect(await connect.isDisabled()).toBe(true);
    await section.getByLabel(/free AgentMail account/).check();
    await connect.click();
    await section.getByText(/Hosted inboxes connected/).waitFor();
    expect(await input.inputValue()).toBe("");
    await page.reload();
    await section.getByText(/Hosted inboxes connected/).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(calls).toEqual(["GET https://api.agentmail.to/v0/inboxes?limit=4"]);
    expect(await (await fetch(origin + "/api/agent-mail")).text()).not.toContain("fixture-secret");
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    provider.close();
    vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true });
  }
}, 40000);
