import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ mail: undefined as unknown }));
vi.mock("../integrations/agent-mail.js", async importOriginal => ({
  ...await importOriginal<typeof import("../integrations/agent-mail.js")>(),
  agentMail: () => fixture.mail,
}));
import { AgentMail } from "../integrations/agent-mail.js";
import { browserForJob, closeBrowserForJob, performBrowserAction } from "../browser/agent-browser.js";

it("fills protected registration fields and confirms only the scoped mailbox without exposing secrets", async () => {
  const home = mkdtempSync(join(tmpdir(), "mail-browser-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const secrets = new Map<string, string>();
  const vault = { get: (k: string) => secrets.get(k), put: (k: string, v: string) => { secrets.set(k, v); },
    remove: (k: string) => { secrets.delete(k); } };
  let recipient = "";
  const fetcher: typeof fetch = async input => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/connection") return Response.json({ domain: "agents.example.com", verified: true, inbound: true,
      outbound: false, free: { inboxes: 10, messagesPerDay: 10 } });
    const username = path.split("/")[3];
    recipient = username + "@agents.example.com";
    if (path.endsWith("/messages")) return Response.json({ cursor: "1", more: false, messages: [
      { id: "confirm", to: recipient, from: "noreply@example.com", subject: "Confirm account",
        text: "https://example.com/confirm?token=private-fixture-token" },
    ] });
    return Response.json({ username, email: recipient });
  };
  const mail = new AgentMail({ database: join(home, "mail.db"), vault, fetcher, isActiveAgent: id => id === "alpha" });
  fixture.mail = mail;
  const scope = { agentId: "alpha", jobId: "job-one" };
  const task = "Register a free account at https://example.com/";
  const transport = async (request: { url: string }) => ({
    status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(request.url.includes("/confirm")
      ? "<h1>Email confirmed</h1>"
      : '<form method="post" action="/register"><input type="email" name="email"><input type="password" name="password"><button>Register</button></form>'),
  });
  try {
    await mail.connect("https://mail.example.com", "fixture-token");
    await browserForJob(scope, task, () => {}, transport);
    await performBrowserAction(scope, task, () => {}, { action: "navigate", url: "https://example.com/" });
    expect(await performBrowserAction(scope, task, () => {}, { action: "credential", index: 0, field: "email" })).toContain("completed");
    expect(await performBrowserAction(scope, task, () => {}, { action: "credential", index: 1, field: "password" })).toContain("completed");
    const password = vault.get("site:alpha:https://example.com")!;
    const inbox = JSON.stringify(await mail.read("alpha"));
    expect(inbox).not.toContain(password);
    expect(inbox).not.toContain("private-fixture-token");
    expect(await performBrowserAction(scope, task, () => {}, { action: "confirm" })).toContain("completed");
    const inspected = await performBrowserAction(scope, task, () => {}, { action: "inspect" });
    expect(inspected).not.toContain(password);
    expect(inspected).not.toContain("private-fixture-token");
  } finally {
    await closeBrowserForJob(scope); mail.close(); fixture.mail = undefined;
    vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true });
  }
}, 30000);
