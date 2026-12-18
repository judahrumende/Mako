import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { tools } from "./fixtures/business-tools.js";
import { privateWrite } from "../private-storage.js";
import { withSalesLock } from "../dispatch-lock.js";
import { configureBusinessSales, provisionBusinessInbox } from "../integrations/business-sales.js";
import { initializeAgent } from "../local-config.js";
import { enrollHost, inviteHost, acceptHost, quiesceHost, exportHostBundle, restoreHostBundle, transferHost, activateHost } from "../host-handover.js";
import { startHostReconnect } from "../host-reconnect.js";
import { hostMayDispatch } from "../host-authority.js";

it.each(["success", "interrupted"])("checks Business tools before activation with %s verification", async mode => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-business-"));
  const source = path.join(root, "source"), staging = path.join(root, "staging"), restored = path.join(root, "restored");
  fs.mkdirSync(source); fs.mkdirSync(staging);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  const actualFetch = globalThis.fetch;
  let calls = 0;
  let inboxChecks = 0, inboxId = "", email = "";
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    expect(url.origin).toBe("https://backend.composio.dev");
    expect(new Headers(init?.headers).get("x-api-key")).toBe("fixture-project-key");
    if (url.pathname === "/api/v3.1/tool_router/session") {
      const body = JSON.parse(String(init?.body));
      expect(body.user_id).toBe("archipelago_11111111-1111-4111-8111-111111111111");
      return Response.json({ mcp: { url: "https://backend.composio.dev/mcp/fixture" }, session_id: "fixture-session" });
    }
    if (init?.method === "GET" || init?.method === "DELETE") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "initialize") return reply({ protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } });
    if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (request.method === "tools/list") return reply({ tools });
    expect(request.method).toBe("tools/call");
    const result = (data: unknown, amount: string) => reply({ content: [{ type: "text", text: JSON.stringify({
      successful: true, data: JSON.stringify(data), instant_charge: { amount, currency: "USD" },
    }) }] });
    if (request.params.name === "AGENT_MAIL_CREATE_INBOX") {
      email = request.params.arguments.username + "@composio.agentmail.to";
      inboxId = email + ".fixture-signature";
      return result({ inbox_id: inboxId, email, deactivate_at: new Date(Date.now() + 86400000).toISOString() }, "2");
    }
    if (request.params.name === "AGENT_MAIL_LIST_POD_INBOXES") {
      inboxChecks++;
      return result({ inboxes: [{ inbox_id: inboxId, email }] }, "0");
    }
    expect(request.params.name).toBe("TAVILY_SEARCH");
    calls++;
    if (mode === "interrupted") throw new Error("Simulated lost provider acknowledgement.");
    return reply({ content: [{ type: "text", text: JSON.stringify({ successful: true,
      data: JSON.stringify({ results: [] }), instant_charge: { amount: "0.008", currency: "USD" } }) }] });
  });
  let server: ReturnType<typeof startHostReconnect> extends Promise<infer T> ? T | undefined : never;
  try {
    await initializeAgent("alpha", "Review the fixture.");
    privateWrite("business-mcp.json", JSON.stringify({ key: "fixture-project-key",
      userId: "archipelago_11111111-1111-4111-8111-111111111111", url: "https://backend.composio.dev/mcp/fixture" }));
    await withSalesLock(source, async lease => {
      configureBusinessSales(lease, { market: "Australia", enabled: true, allowance: "10", approved: true });
      await provisionBusinessInbox(lease, true);
    });
    enrollHost(path.join(root, "authority.db"));
    const invitation = await inviteHost();
    vi.stubEnv("ARCHIPELAGO_HOME", staging); await acceptHost(invitation);
    vi.stubEnv("ARCHIPELAGO_HOME", source); await quiesceHost();
    const bundle = path.join(root, "bundle"); await exportHostBundle(bundle);
    vi.stubEnv("ARCHIPELAGO_HOME", staging); await restoreHostBundle(bundle, restored);
    vi.stubEnv("ARCHIPELAGO_HOME", source); await transferHost();
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    await expect(activateHost()).rejects.toThrow(/original services/i);
    server = await startHostReconnect();
    if (!server.listening) await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback.");
    const origin = "http://127.0.0.1:" + address.port;
    const post = (key: string, approved: boolean) => actualFetch(origin + "/reconnect/business", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ key, approved }),
    });
    expect((await post("wrong-key", true)).status).toBe(400);
    expect((await post("fixture-project-key", false)).status).toBe(400);
    expect(calls).toBe(0);
    expect(inboxChecks).toBe(0);
    const response = await post("fixture-project-key", true);
    expect(response.status).toBe(mode === "success" ? 200 : 400);
    expect(await response.text()).not.toContain("fixture-project-key");
    expect(calls).toBe(1);
    expect(inboxChecks).toBe(1);
    expect(hostMayDispatch()).toBe(false);
    if (mode === "interrupted") {
      await expect(activateHost()).rejects.toThrow(/reconcile Business tools/i);
      expect((await post("fixture-project-key", true)).status).toBe(400);
      expect(calls).toBe(1);
      expect(hostMayDispatch()).toBe(false);
      return;
    }
    await activateHost();
    expect(hostMayDispatch()).toBe(true);
    expect((await post("fixture-project-key", true)).status).toBe(403);
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30000);
