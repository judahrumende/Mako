import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { privateWrite, refreshChatGptModels } from "../inference/chatgpt-session.js";
import { saveOpenAiKey } from "../inference/openai-session.js";
import { withSalesLock } from "../dispatch-lock.js";
import { connectBraveSearch } from "../integrations/brave-search.js";
import { checkMailConnection, confirmSentMail, sendSalesMail } from "../sales-mail.js";

let home: string;
const localFetch = globalThis.fetch;
const provider = vi.fn();

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "health-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  vi.stubGlobal("fetch", provider.mockReset());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function readiness() {
  const server = createDashboardServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback server.");
    const response = await localFetch(`http://127.0.0.1:${address.port}/api/workspace-readiness`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain("fixture-secret");
    return body.connections;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

it("does not equate configuration with verified access or probe any provider", async () => {
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-secret", checkedAt: Date.now() }));
  expect(await readiness()).toMatchObject({
    text: { state: "unconfigured" },
    api: { state: "unverified", lastSuccessAt: null, remedy: expect.any(String) },
    search: { state: "unconfigured" },
    mailbox: { state: "unconfigured" },
  });
  expect(provider).not.toHaveBeenCalled();
});

it("ages confirmed model access after 15 minutes, and a later outage or key change overrides it", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  provider.mockResolvedValueOnce(Response.json({ id: "gpt-6-luna" }));
  await saveOpenAiKey("fixture-secret");
  clock.mockReturnValue(now + 899_999);
  expect((await readiness()).api).toMatchObject({
    state: "verified", lastSuccessAt: now, source: "Model access", checkedAt: now,
  });
  clock.mockReturnValue(now + 900_000);
  expect((await readiness()).api.state).toBe("stale");
  provider.mockResolvedValueOnce(Response.json({ id: "gpt-6-luna" }));
  await saveOpenAiKey("fixture-secret");
  provider.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(saveOpenAiKey("fixture-secret")).rejects.toThrow();
  expect((await readiness()).api).toMatchObject({ state: "unavailable", lastSuccessAt: now + 900_000 });
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture-secret-new", checkedAt: Date.now() }));
  expect((await readiness()).api).toMatchObject({ state: "unverified", lastSuccessAt: null });
  unlinkSync(join(home, "openai-connection.json"));
  expect((await readiness()).api.state).toBe("unconfigured");
  privateWrite("openai-connection.json", "{");
  expect((await readiness()).api.state).toBe("unavailable");
  expect(provider).toHaveBeenCalledTimes(3);
});

it("binds text model discovery to the current account and respects expiry and lost access", async () => {
  const now = Date.now();
  const saved = {
    clientId: "local", subject: "owner", email: "owner@example.org", accessToken: "fixture-secret",
    refreshToken: "fixture-secret-refresh", idToken: "fixture-secret-id", expiresAt: now + 120_000,
    model: "gpt-6.2-sol", scopes: ["chatgpt.tokens.use.direct"], checkedAt: now, refreshedAt: now,
  };
  privateWrite("chatgpt-session.json", JSON.stringify(saved));
  expect((await readiness()).text.state).toBe("unverified");
  provider.mockResolvedValueOnce(Response.json({ models: [{ visibility: "list", slug: saved.model }] }));
  await refreshChatGptModels();
  const text = (await readiness()).text;
  expect(text.state).toBe("verified");
  privateWrite("chatgpt-session.json", JSON.stringify({ ...saved, subject: "someone-else" }));
  expect((await readiness()).text.state).toBe("unverified");
  privateWrite("chatgpt-session.json", JSON.stringify({ ...saved, expiresAt: now }));
  expect((await readiness()).text.state).toBe("expired");
  privateWrite("chatgpt-session.json", JSON.stringify(saved));
  provider.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(refreshChatGptModels()).rejects.toThrow();
  expect((await readiness()).text).toMatchObject({ state: "rejected", lastSuccessAt: text.lastSuccessAt });
  provider.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(refreshChatGptModels()).rejects.toMatchObject({ kind: "auth" });
  expect((await readiness()).text).toMatchObject({ state: "unavailable", lastSuccessAt: text.lastSuccessAt });
  expect(provider).toHaveBeenCalledTimes(3);
});

it("reports independent Brave and Gmail checks and keeps last success after denial", async () => {
  const gmail = { clientId: "client", clientSecret: "fixture-secret", accessToken: "fixture-secret-token",
    refreshToken: "fixture-secret-refresh", email: "owner@example.org", expiresAt: Date.now() + 120_000 };
  privateWrite("sales-mail-session.json", JSON.stringify(gmail));
  const search = () => withSalesLock(home, lease => connectBraveSearch(lease, "fixture-secret-search", true));
  provider.mockResolvedValueOnce(Response.json({ type: "search" }));
  await search();
  expect((await readiness()).mailbox.state).toBe("unverified");
  provider.mockResolvedValueOnce(Response.json({ emailAddress: gmail.email }));
  await checkMailConnection();
  const healthy = await readiness();
  expect(healthy).toMatchObject({ search: { state: "verified" }, mailbox: { state: "verified" } });
  provider.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await search();
  provider.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await checkMailConnection();
  expect(await readiness()).toMatchObject({
    search: { state: "rejected", lastSuccessAt: healthy.search.lastSuccessAt },
    mailbox: { state: "rejected", lastSuccessAt: healthy.mailbox.lastSuccessAt },
  });
  privateWrite("sales-mail-session.json", JSON.stringify({ ...gmail, expiresAt: Date.now() }));
  expect((await readiness()).mailbox.state).toBe("expired");
  expect(provider).toHaveBeenCalledTimes(4);
});

it.each(["send", "reconcile"])("restores Gmail health after a confirmed %s following an outage", async operation => {
  const email = "owner@example.org";
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture-secret",
    accessToken: "token", refreshToken: "refresh", email, expiresAt: Date.now() + 120_000 }));
  provider.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await checkMailConnection();
  expect((await readiness()).mailbox.state).toBe("unavailable");
  const mail = { messageId: "test", to: "buyer@example.org", subject: "Test", body: "Approved text" };
  const receipt = { id: "sent", threadId: "thread" };
  if (operation === "send") {
    provider.mockResolvedValueOnce(Response.json(receipt));
    expect(await sendSalesMail({ ...mail, contact: { inbound: false, auditCents: 29_900 } })).toEqual(receipt);
  } else {
    provider.mockResolvedValueOnce(Response.json({ messages: [receipt] }));
    provider.mockResolvedValueOnce(Response.json({ ...receipt, labelIds: ["SENT"], payload: {
      mimeType: "text/plain", body: { data: Buffer.from(mail.body).toString("base64url") },
      headers: Object.entries({ From: email, To: mail.to, Subject: mail.subject, "Message-ID": "<test@archipelago.local>" })
        .map(([name, value]) => ({ name, value })),
    } }));
    expect(await confirmSentMail(mail)).toEqual(receipt);
  }
  expect((await readiness()).mailbox).toMatchObject({ state: "verified", source: operation === "send" ? "Mail send" : "Mail request" });
  expect(provider).toHaveBeenCalledTimes(operation === "send" ? 2 : 3);
});

it("keeps damaged business settings scoped and does not substitute another inbox", async () => {
  privateWrite("business-sales.json", "{");
  privateWrite("sales-mail-session.json", JSON.stringify({ clientId: "client", clientSecret: "fixture-secret",
    accessToken: "token", refreshToken: "refresh", email: "owner@example.org", expiresAt: Date.now() + 120_000 }));
  expect(await readiness()).toMatchObject({
    text: { state: "unconfigured" }, mailbox: { provider: "AgentMail", state: "unavailable" },
    gmail: { provider: "Gmail", state: "unverified" },
  });
  expect(provider).not.toHaveBeenCalled();
});
