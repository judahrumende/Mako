import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { privateWrite } from "../private-storage.js";
import { initializeAgent } from "../local-config.js";
import { enrollHost, inviteHost, acceptHost, quiesceHost, exportHostBundle, restoreHostBundle, transferHost, activateHost } from "../host-handover.js";
import { startHostReconnect } from "../host-reconnect.js";
import { hostMayDispatch } from "../host-authority.js";

it("requires the original Gmail mailbox and Brave key through the isolated listener", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-legacy-"));
  const source = path.join(root, "source"), staging = path.join(root, "staging"), restored = path.join(root, "restored");
  fs.mkdirSync(source); fs.mkdirSync(staging);
  vi.stubEnv("ARCHIPELAGO_HOME", source);
  const actualFetch = globalThis.fetch;
  let mailbox = "other@example.com", searches = 0;
  const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return actualFetch(input, init);
    if (url.href === "https://oauth2.googleapis.com/token") return Response.json({
      access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600,
      token_type: "Bearer", scope: scopes.join(" "),
    });
    if (url.hostname === "gmail.googleapis.com") return Response.json({ emailAddress: mailbox });
    if (url.hostname === "api.search.brave.com") {
      searches++;
      expect(new Headers(init?.headers).get("X-Subscription-Token")).toBe("fixture-brave-key");
      return Response.json({ web: { results: [] } });
    }
    throw new Error("Unexpected outbound request.");
  });
  let server: Awaited<ReturnType<typeof startHostReconnect>> | undefined;
  try {
    await initializeAgent("alpha", "Review the fixture.");
    privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "fixture-client", clientSecret: "fixture-secret",
      accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() + 60000, email: "owner@example.com" }));
    privateWrite("sales-search.json", JSON.stringify({ key: "fixture-brave-key", market: "Australia", enabled: true }));
    enrollHost(path.join(root, "authority.db"));
    const invite = await inviteHost();
    vi.stubEnv("ARCHIPELAGO_HOME", staging); await acceptHost(invite);
    vi.stubEnv("ARCHIPELAGO_HOME", source); await quiesceHost();
    const bundle = path.join(root, "bundle"); await exportHostBundle(bundle);
    vi.stubEnv("ARCHIPELAGO_HOME", staging); await restoreHostBundle(bundle, restored);
    vi.stubEnv("ARCHIPELAGO_HOME", source); await transferHost();
    vi.stubEnv("ARCHIPELAGO_HOME", restored);
    server = await startHostReconnect();
    if (!server.listening) await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback.");
    const origin = "http://127.0.0.1:" + address.port;
    const post = (route: string, body: unknown, from = origin) => actualFetch(origin + route, {
      method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await post("/reconnect/brave", { key: "fixture-brave-key", approved: true }, "https://example.com")).status).toBe(403);
    expect((await post("/reconnect/brave", { key: "other-key", approved: true })).status).toBe(400);
    expect((await post("/reconnect/brave", { key: "fixture-brave-key", approved: false })).status).toBe(400);
    expect(searches).toBe(0);
    expect((await post("/reconnect/brave", { key: "fixture-brave-key", approved: true })).status).toBe(200);
    expect(searches).toBe(1);
    const healthFile = path.join(restored, "health-brave.json");
    const health = fs.readFileSync(healthFile);
    fs.writeFileSync(healthFile, "{}");
    await expect(activateHost()).rejects.toThrow(/connection evidence changed/i);
    fs.writeFileSync(healthFile, health);
    const signIn = async () => {
      const result = await post("/reconnect/gmail", { clientId: "fixture-client", clientSecret: "fixture-secret" });
      const url = new URL((await result.json()).url);
      return actualFetch(origin + "/auth/gmail/callback?" + new URLSearchParams({
        state: url.searchParams.get("state")!, code: "fixture-code",
      }), { redirect: "manual" });
    };
    expect((await signIn()).headers.get("Location")).toContain("failed");
    await expect(activateHost()).rejects.toThrow(/original services/i);
    mailbox = "owner@example.com";
    expect((await signIn()).headers.get("Location")).toContain("connected");
    expect(hostMayDispatch()).toBe(false);
    await activateHost();
    expect(hostMayDispatch()).toBe(true);
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30000);
