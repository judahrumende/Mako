import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AgentMail } from "../integrations/agent-mail.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agent-mail-")); roots.push(root);
  const secrets = new Map<string, string>();
  const vault = {
    get: (key: string) => secrets.get(key),
    put: (key: string, value: string) => { secrets.set(key, value); },
    remove: (key: string) => { secrets.delete(key); },
  };
  const calls: string[] = [];
  let failCreate = false;
  let messages: object[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); calls.push(url.pathname);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-token");
    if (url.pathname === "/v1/connection") return Response.json({ domain: "agents.example.com", verified: true,
      inbound: true, outbound: false, free: { inboxes: 100, messagesPerDay: 100 } });
    const match = /^\/v1\/inboxes\/([a-z0-9-]+)(\/messages)?$/.exec(url.pathname);
    if (!match) return new Response(null, { status: 404 });
    const username = match[1];
    if (match[2]) return Response.json({ messages, cursor: "1", more: false });
    if (failCreate) { failCreate = false; throw new Error("connection lost"); }
    return Response.json({ username, email: username + "@agents.example.com" });
  };
  const options = { database: join(root, "mail.db"), vault, fetcher, isActiveAgent: (id: string) => ["alpha", "beta"].includes(id) };
  return { options, calls, secrets, setFail: () => { failCreate = true; }, setMessages: (value: object[]) => { messages = value; } };
}

it("reconciles a stable inbox after an uncertain provision and isolates each agent", async () => {
  const f = fixture(); const mail = new AgentMail(f.options);
  await mail.connect("https://mail.example.com", "fixture-token");
  f.setFail();
  await expect(mail.ensureInbox("alpha")).rejects.toThrow();
  const alpha = await mail.ensureInbox("alpha");
  const beta = await mail.ensureInbox("beta");
  expect(alpha.email).not.toBe(beta.email);
  expect(f.calls.filter(path => path.startsWith("/v1/inboxes/") && !path.endsWith("/messages"))[0])
    .toBe(f.calls.filter(path => path.startsWith("/v1/inboxes/") && !path.endsWith("/messages"))[1]);
  await expect(mail.ensureInbox("stranger")).rejects.toThrow();
  mail.close();
  const restarted = new AgentMail(f.options);
  expect(await restarted.ensureInbox("alpha")).toEqual(alpha);
  restarted.close();
});

it("binds confirmation to the pending account, origin and recipient and deduplicates after restart", async () => {
  const f = fixture(); const mail = new AgentMail(f.options);
  await mail.connect("https://mail.example.com", "fixture-token");
  const inbox = await mail.ensureInbox("alpha");
  const pending = await mail.beginRegistration("alpha", "https://service.example.com");
  f.setMessages([
    { id: "bad", to: "other@agents.example.com", from: "noreply@service.example.com", subject: "Confirm your email", text: "https://service.example.com/confirm?token=bad" },
    { id: "good", to: inbox.email, from: "noreply@service.example.com", subject: "Confirm your email", text: "https://service.example.com/confirm?token=good" },
  ]);
  let link = "";
  await mail.useConfirmation("alpha", "https://service.example.com", async value => { link = value; });
  expect(link).toBe("https://service.example.com/confirm?token=good");
  expect(pending.email).toBe(inbox.email);
  await expect(mail.useConfirmation("beta", "https://service.example.com", async () => {})).rejects.toThrow();
  await expect(mail.useConfirmation("alpha", "https://other.example.com", async () => {})).rejects.toThrow();
  mail.close();
  const restarted = new AgentMail(f.options);
  await expect(restarted.useConfirmation("alpha", "https://service.example.com", async () => {})).rejects.toThrow();
  restarted.close();
});

it("sends only an authorized scoped draft and checks the original identity on retry", async () => {
  const f = fixture();
  const original = f.options.fetcher;
  let sends = 0;
  f.options.fetcher = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/connection") return Response.json({ domain: "agents.example.com", verified: true,
      inbound: true, outbound: true, free: { inboxes: 100, messagesPerDay: 100 } });
    if (url.pathname.includes("/send")) {
      if (init?.method === "POST") sends++;
      return Response.json({ state: "sent", receipt: "fixture-receipt" });
    }
    return original(input, init);
  };
  const mail = new AgentMail(f.options);
  await mail.connect("https://mail.example.com", "fixture-token");
  const scope = { agentId: "alpha", conversationId: "conversation", jobId: "job" };
  const id = mail.prepareDraft(scope, "owner@example.com", "Meeting", "Meeting confirmed.");
  await expect(mail.sendDraft({ ...scope, agentId: "beta" }, id, () => {})).rejects.toThrow();
  await expect(mail.sendDraft(scope, id, () => { throw new Error("denied"); })).rejects.toThrow();
  expect(sends).toBe(0);
  expect(await mail.sendDraft(scope, id, () => {})).toBe("sent");
  expect(await mail.sendDraft(scope, id, () => {})).toBe("sent");
  expect(sends).toBe(1);
  mail.close();
});

it("uses only the confirmed account for the exact agent and service, with bounded sign-in attempts", async () => {
  const f = fixture(); const mail = new AgentMail(f.options);
  await mail.connect("https://mail.example.com", "fixture-token");
  const inbox = await mail.ensureInbox("alpha");
  await mail.beginRegistration("alpha", "https://service.example.com");
  const use = async () => {};
  await expect(mail.withVerifiedAccount("alpha", "https://service.example.com", "job-0", use)).rejects.toThrow();
  f.setMessages([{ id: "good", to: inbox.email, from: "noreply@service.example.com",
    subject: "Confirm your email", text: "https://service.example.com/confirm?token=good" }]);
  await mail.useConfirmation("alpha", "https://service.example.com", use);
  await expect(mail.withVerifiedAccount("beta", "https://service.example.com", "job-0", use)).rejects.toThrow();
  await expect(mail.withVerifiedAccount("alpha", "https://other.example.com", "job-0", use)).rejects.toThrow();
  for (let i = 1; i <= 3; i++) {
    await mail.withVerifiedAccount("alpha", "https://service.example.com", "job-" + i, async (email, password) => {
      expect(email).toBe(inbox.email); expect(password.length).toBeGreaterThan(20);
    });
  }
  await expect(mail.withVerifiedAccount("alpha", "https://service.example.com", "job-4", use)).rejects.toThrow();
  mail.close();
});

it("links hosted inboxes without a domain and reconciles a lost create response without spending or cross-reading", async () => {
  const f = fixture();
  const inboxes: { email: string; inbox_id: string; client_id: string }[] = [];
  let posts = 0;
  const mail = new AgentMail({ ...f.options, fetcher: async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.agentmail.to");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture-token");
    if (init?.method === "POST") {
      posts++;
      const { username, client_id } = JSON.parse(String(init.body));
      const row = { email: username + "@agentmail.to", inbox_id: "box-" + posts, client_id };
      inboxes.push(row);
      if (posts === 1) throw Error("Lost reply");
      return Response.json(row);
    }
    if (url.pathname === "/v0/inboxes") return Response.json({ inboxes, count: inboxes.length });
    if (url.pathname === "/v0/inboxes/box-1/messages") return Response.json({ messages: [
      { inbox_id: "box-1", message_id: "m1" }, { inbox_id: "box-2", message_id: "m2" },
    ] });
    if (url.pathname === "/v0/inboxes/box-1/messages/m1") return Response.json({ inbox_id: "box-1", message_id: "m1",
      from: "A Sender <a@example.com>", to: [inboxes[0].email], subject: "Hello", text: "Private message" });
    throw Error("Unexpected route");
  } });
  try {
    const connected = await mail.connectHosted("fixture-token", true);
    expect(connected).toMatchObject({ configured: true, domain: "agentmail.to", outbound: false });
    expect(posts).toBe(0);
    await expect(mail.ensureInbox("alpha")).rejects.toThrow();
    expect((await mail.ensureInbox("alpha")).email).toBe(inboxes[0].email);
    await mail.ensureInbox("beta");
    expect(posts).toBe(2);
    expect(await mail.read("alpha")).toMatchObject([{ sender: "a@example.com", body: "Private message" }]);
    expect(await mail.read("alpha")).toHaveLength(1);
    await expect(mail.connectHosted("fixture-token", false)).rejects.toThrow();
  } finally { mail.close(); }
});

it("keeps a hosted key separate from another fleet's gateway in the same Keychain", async () => {
  const first = fixture(), second = fixture();
  const gateway = new AgentMail(first.options);
  const hosted = new AgentMail({ ...second.options, vault: first.options.vault,
    fetcher: async () => Response.json({ inboxes: [] }) });
  try {
    await gateway.connect("https://mail.example.com", "fixture-token");
    await hosted.connectHosted("hosted-fixture", true);
    expect((await gateway.ensureInbox("alpha")).email).toMatch(/@agents.example.com$/);
  } finally { hosted.close(); gateway.close(); }
});
