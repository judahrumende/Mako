import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createGateway } from "../../infrastructure/agent-mail/gateway.mjs";

it("receives durable scoped mail while the local fleet is offline and deduplicates delivery", async () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync("infrastructure/agent-mail/schema.sql", "utf8"));
  const DB = { prepare(sql: string) {
    const statement = sqlite.prepare(sql);
    const build = (args: unknown[]) => ({
      first: async () => statement.get(...args),
      all: async () => ({ results: statement.all(...args) }),
      run: async () => ({ meta: { changes: statement.run(...args).changes } }),
    });
    return { ...build([]), bind: (...args: unknown[]) => build(args) };
  } };
  const env = { DB, DOMAIN: "agents.example.com", API_KEY: "fixture-token", FREE_PLAN_CONFIRMED: "yes", FREE_INBOX_LIMIT: "2", FREE_DAILY_LIMIT: "10" };
  const gateway = createGateway(async () => ({ from: "noreply@service.example.com", subject: "Verify account", text: "https://service.example.com/verify?token=secret" }));
  const call = (path: string, method = "GET", token = "fixture-token") => gateway.fetch(new Request("https://mail.example.com" + path, {
    method, headers: { Authorization: "Bearer " + token },
  }), env);
  const a = "a-00000000-0000-4000-8000-000000000001";
  const b = "a-00000000-0000-4000-8000-000000000002";
  try {
    expect((await call("/v1/connection", "GET", "wrong")).status).toBe(401);
    expect((await (await call("/v1/connection")).json()).verified).toBe(false);
    await gateway.email({ to: "probe@agents.example.com" }, env);
    expect((await (await call("/v1/connection")).json()).verified).toBe(true);
    expect((await call("/v1/inboxes/" + a, "PUT")).status).toBe(200);
    expect((await call("/v1/inboxes/" + b, "PUT")).status).toBe(200);
    const deliver = () => gateway.email({ to: a + "@agents.example.com", rawSize: 4, raw: new Blob(["mail"]).stream(),
      from: "noreply@service.example.com", setReject: () => { throw new Error("Unexpected rejection"); } }, env);
    await deliver(); await deliver();
    const first = await (await call("/v1/inboxes/" + a + "/messages")).json();
    expect(first.messages).toHaveLength(1);
    expect((await (await call("/v1/inboxes/" + b + "/messages")).json()).messages).toHaveLength(0);
    expect((await (await call("/v1/inboxes/" + a + "/messages?after=" + first.cursor)).json()).messages).toHaveLength(0);
  } finally { sqlite.close(); }
});

it("sends only to a configured verified recipient and never repeats a claimed send", async () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync("infrastructure/agent-mail/schema.sql", "utf8"));
  const DB = { prepare(sql: string) {
    const statement = sqlite.prepare(sql);
    const build = (args: unknown[]) => ({
      first: async () => statement.get(...args), all: async () => ({ results: statement.all(...args) }),
      run: async () => ({ meta: { changes: statement.run(...args).changes } }),
    });
    return { ...build([]), bind: (...args: unknown[]) => build(args) };
  } };
  let sent = 0;
  const env = { DB, DOMAIN: "agents.example.com", API_KEY: "fixture-token", FREE_PLAN_CONFIRMED: "yes",
    FREE_INBOX_LIMIT: "2", FREE_DAILY_LIMIT: "10", VERIFIED_RECIPIENTS: "owner@example.com",
    EMAIL: { send: async () => { sent++; return { messageId: "provider-receipt" }; } } };
  const gateway = createGateway(async () => ({}));
  const username = "a-00000000-0000-4000-8000-000000000001";
  const call = (path: string, method: string, body?: object) => gateway.fetch(new Request("https://mail.example.com" + path, {
    method, headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" }, body: body && JSON.stringify(body),
  }), env);
  try {
    await gateway.email({ to: "probe@agents.example.com" }, env);
    await call("/v1/inboxes/" + username, "PUT");
    const path = "/v1/inboxes/" + username + "/send";
    const draft = { id: "00000000-0000-4000-8000-000000000002", to: "other@example.com", subject: "Meeting", text: "Meeting confirmed." };
    expect((await call(path, "POST", draft)).status).toBe(403);
    draft.to = "owner@example.com";
    expect((await call(path, "POST", draft)).status).toBe(200);
    expect((await call(path, "POST", draft)).status).toBe(200);
    expect(sent).toBe(1);
  } finally { sqlite.close(); }
});
