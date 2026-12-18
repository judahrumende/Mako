import { hostedInboxes, hostedOrigin } from "./hosted-inboxes.js";
import Database from "better-sqlite3";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentIds, fleetDirectory } from "../fleet-paths.js";
import { requireDispatch } from "../operating-mandate.js";
import { agentGatewayFetch } from "./agent-gateway-fetch.js";
import { agentVault, type AgentVault } from "./agent-vault.js";

type Options = {
  database?: string;
  vault?: AgentVault;
  fetcher?: typeof fetch;
  isActiveAgent?: (id: string) => boolean;
};
type Inbox = { agent: string; username: string; email: string | null; cursor: string | null };
type Registration = { agent: string; origin: string; email: string; expires: number; state: string; sends: number };
type Connection = { scopedVault?: boolean; endpoint: string; domain: string; outbound: boolean; inboxLimit: number; dailyLimit: number; checkedAt: number };
type Message = { id: string; to: string; from: string; subject: string; text: string };

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid mail provider response.");
  return value as Record<string, unknown>;
};
function domainName(value: unknown): string {
  if (typeof value !== "string" || value.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)) {
    throw new Error("Invalid mail domain.");
  }
  return value;
}
export function serviceOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter an HTTPS service origin without a path.");
  }
  domainName(url.hostname);
  return url.origin;
}
function bounded(value: unknown, max: number): string {
  if (typeof value !== "string" || !value || value.length > max || value.includes("\0")) throw new Error("Invalid mail provider response.");
  return value;
}
function positive(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error("Invalid mail provider limits.");
  return Number(value);
}
function providerConnection(raw: unknown): Omit<Connection, "endpoint" | "checkedAt"> {
  const body = object(raw);
  const free = object(body.free);
  if (body.verified !== true || body.inbound !== true || typeof body.outbound !== "boolean") {
    throw new Error("Verify the provider domain and inbound routing first.");
  }
  return { domain: domainName(body.domain), outbound: body.outbound,
    inboxLimit: positive(free.inboxes), dailyLimit: positive(free.messagesPerDay) };
}

export class AgentMail {
  private readonly db: Database.Database;
  private readonly vault: AgentVault;
  private readonly fetcher: typeof fetch;
  private readonly active: (id: string) => boolean;
  private readonly syncs = new Map<string, Promise<void>>();
  constructor(options: Options = {}) {
    this.vault = options.vault ?? agentVault;
    this.fetcher = options.fetcher ?? agentGatewayFetch;
    this.active = options.isActiveAgent ?? (id => agentIds().includes(id));
    const file = options.database ?? join(fleetDirectory(), "agent-mail.db");
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.())) throw new Error("Agent mail storage is not private.");
    this.db = new Database(file);
    chmodSync(file, 0o600);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mail_schema (version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS mail_connection (id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_inboxes (agent TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, email TEXT, cursor TEXT);
      CREATE TABLE IF NOT EXISTS registrations (agent TEXT NOT NULL, origin TEXT NOT NULL, email TEXT NOT NULL,
        expires INTEGER NOT NULL, state TEXT NOT NULL, sends INTEGER NOT NULL, PRIMARY KEY(agent,origin));
      CREATE TABLE IF NOT EXISTS account_login_attempts (agent TEXT NOT NULL, origin TEXT NOT NULL,
        job TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(agent,origin,job));
      CREATE TABLE IF NOT EXISTS agent_drafts (id TEXT PRIMARY KEY, agent TEXT NOT NULL, conversation TEXT NOT NULL,
        job TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL,
        fingerprint TEXT NOT NULL, UNIQUE(agent,fingerprint));
      CREATE TABLE IF NOT EXISTS mail_messages (agent TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(agent,id));
      INSERT OR IGNORE INTO mail_schema VALUES (1);
    `);
  }
  close() { this.db.close(); }
  private assertAgent(agent: string) {
    if (this.active === undefined) throw new Error("Agent is unavailable.");
    if (this.vault === agentVault) requireDispatch(agent);
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(agent) || !this.active(agent)) throw new Error("Agent is unavailable.");
  }
  private config(): Connection | undefined {
    const row = this.db.prepare<[], { config: string }>("SELECT config FROM mail_connection WHERE id=1").get();
    return row ? JSON.parse(row.config) as Connection : undefined;
  }
  private async request(endpoint: string, token: string, path: string, method = "GET", body?: unknown) {
    const response = await this.fetcher(endpoint + path, { method, redirect: "error", signal: AbortSignal.timeout(15_000),
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" } });
    if (!response.ok) throw new Error("Mail provider request could not be confirmed.");
    const raw = await response.text();
    if (raw.length > 1_000_000) throw new Error("Mail provider response exceeds the limit.");
    return JSON.parse(raw) as unknown;
  }
  private hosted(token: string) {
    return hostedInboxes((path, method, body) => this.request(hostedOrigin, token, path, method, body));
  }
  private verify(endpoint: string, token: string) {
    if (endpoint === hostedOrigin) {
      const saved = this.db.prepare<[], string>("SELECT username FROM agent_inboxes WHERE email IS NOT NULL").pluck().all();
      return this.hosted(token).check(saved);
    }
    return this.request(endpoint, token, "/v1/connection").then(providerConnection);
  }
  async connectHosted(token: string, confirmed: boolean) {
    if (!confirmed) throw Error("Confirm a free hosted account first.");
    return this.saveConnection(hostedOrigin, token);
  }
  async connect(endpoint: string, token: string) {
    if (serviceOrigin(endpoint) === hostedOrigin) throw Error("Use hosted inbox setup.");
    return this.saveConnection(endpoint, token);
  }
  private async saveConnection(endpoint: string, token: string) {
    endpoint = serviceOrigin(endpoint);
    if (!token || token.length > 4096 || /[\x00-\x20\x7f]/.test(token)) throw new Error("Enter a valid provider token.");
    const proof = await this.verify(endpoint, token);
    const previous = this.config();
    if (previous && (previous.endpoint !== endpoint || previous.domain !== proof.domain) &&
        this.db.prepare("SELECT 1 FROM agent_inboxes LIMIT 1").get()) {
      throw new Error("Existing agent inboxes belong to the original provider and domain.");
    }
    const scopedVault = previous?.scopedVault ?? !previous;
    const tokenKey = this.providerKey({ endpoint, scopedVault });
    const oldToken = this.vault.get(tokenKey);
    this.vault.put(tokenKey, token);
    try {
      this.db.prepare("INSERT OR REPLACE INTO mail_connection VALUES (1,?)").run(JSON.stringify({ scopedVault, endpoint, ...proof, checkedAt: Date.now() }));
    } catch (error) {
      if (oldToken) this.vault.put(tokenKey, oldToken); else this.vault.remove(tokenKey);
      throw error;
    }
    return this.status();
  }
  private providerKey(config: Pick<Connection, "endpoint" | "scopedVault">) {
    return config.scopedVault ? "gateway-token:" + digest(this.db.name + "\0" + config.endpoint) : "gateway-token";
  }
  status() {
    const config = this.config();
    if (!config) return { configured: false };
    let credentialAvailable = false;
    try { credentialAvailable = Boolean(this.vault.get(this.providerKey(config))); } catch {}
    return { configured: credentialAvailable, ...config };
  }
  private connection() {
    const config = this.config();
    const token = config && this.vault.get(this.providerKey(config));
    if (!config || !token) throw new Error("Connect Agent inboxes in Settings.");
    return { config, token };
  }
  async ensureInbox(agent: string): Promise<{ email: string }> {
    this.assertAgent(agent);
    let { config, token } = this.connection();
    if (!config.checkedAt || Date.now() - config.checkedAt > 3600_000) {
      const proof = await this.verify(config.endpoint, token);
      if (proof.domain !== config.domain) throw new Error("Mail provider domain changed. Review the connection.");
      config = { scopedVault: config.scopedVault, endpoint: config.endpoint, ...proof, checkedAt: Date.now() };
      this.db.prepare("UPDATE mail_connection SET config=? WHERE id=1").run(JSON.stringify(config));
    }
    let inbox = this.db.prepare<[string], Inbox>("SELECT * FROM agent_inboxes WHERE agent=?").get(agent);
    if (!inbox) {
      this.db.transaction(() => {
        const count = this.db.prepare<[], { n: number }>("SELECT count(*) AS n FROM agent_inboxes").get()!.n;
        if (count >= config.inboxLimit) throw new Error("The verified free inbox limit has been reached.");
        this.db.prepare("INSERT OR IGNORE INTO agent_inboxes(agent,username) VALUES (?,?)").run(agent, "a-" + randomUUID());
      }).immediate();
      inbox = this.db.prepare<[string], Inbox>("SELECT * FROM agent_inboxes WHERE agent=?").get(agent)!;
    }
    if (inbox.email) return { email: inbox.email };
    const result = config.endpoint === hostedOrigin ? await this.hosted(token).ensure(inbox.username)
      : object(await this.request(config.endpoint, token, "/v1/inboxes/" + inbox.username, "PUT"));
    const email = inbox.username + "@" + config.domain;
    if (result.username !== inbox.username || result.email !== email) throw new Error("Provider inbox identity could not be verified.");
    this.db.prepare("UPDATE agent_inboxes SET email=? WHERE agent=? AND username=?").run(email, agent, inbox.username);
    return { email };
  }
  async beginRegistration(agent: string, rawOrigin: string) {
    this.assertAgent(agent);
    const origin = serviceOrigin(rawOrigin);
    const { email } = await this.ensureInbox(agent);
    const old = this.registration(agent, origin);
    if (old) {
      if (old.state !== "pending" || old.expires <= Date.now()) throw new Error("Registration needs review before another attempt.");
      return { email, expires: old.expires };
    }
    const key = this.secretKey(agent, origin);
    this.vault.put(key, randomBytes(32).toString("base64url") + "!aA1");
    const expires = Date.now() + 30 * 60_000;
    this.db.prepare("INSERT INTO registrations VALUES (?,?,?,?,?,?)").run(agent, origin, email, expires, "pending", 1);
    return { email, expires };
  }
  private registration(agent: string, origin: string) {
    return this.db.prepare<[string, string], Registration>("SELECT * FROM registrations WHERE agent=? AND origin=?").get(agent, origin);
  }
  private secretKey(agent: string, origin: string) {
    const prefix = this.config()?.scopedVault ? digest(this.db.name) + ":" : "";
    return prefix + `site:${agent}:${origin}`;
  }
  claimResend(agent: string, rawOrigin: string) {
    this.assertAgent(agent);
    const origin = serviceOrigin(rawOrigin);
    const claim = this.db.prepare("UPDATE registrations SET sends=sends+1 WHERE agent=? AND origin=? AND state='pending' AND expires>? AND sends<2")
      .run(agent, origin, Date.now());
    if (claim.changes !== 1) throw new Error("Confirmation resend limit reached or account needs review.");
  }
  async withVerifiedAccount(agent: string, rawOrigin: string, job: string,
    use: (email: string, password: string) => Promise<void>): Promise<void> {
    this.assertAgent(agent);
    const origin = serviceOrigin(rawOrigin);
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(job)) throw new Error("Invalid sign-in job.");
    const registration = this.registration(agent, origin);
    const password = this.vault.get(this.secretKey(agent, origin));
    if (!registration || registration.state !== "confirmed" || !password) throw new Error("No verified account for this service.");
    this.db.transaction(() => {
      const count = this.db.prepare<[string,string,number], { n: number }>(
        "SELECT count(*) AS n FROM account_login_attempts WHERE agent=? AND origin=? AND at>?"
      ).get(agent, origin, Date.now() - 86400_000)!.n;
      if (count >= 3) throw new Error("Sign-in limit reached. Review the account.");
      this.db.prepare("INSERT INTO account_login_attempts VALUES (?,?,?,?)").run(agent, origin, job, Date.now());
    }).immediate();
    await use(registration.email, password);
  }

  async fill(agent: string, rawOrigin: string, field: "email" | "password", fill: (value: string) => Promise<void>) {
    this.assertAgent(agent);
    const origin = serviceOrigin(rawOrigin);
    const registration = this.registration(agent, origin);
    if (!registration || registration.state === "review" || (registration.state === "pending" && registration.expires <= Date.now())) {
      throw new Error("No authorized account for this service.");
    }
    const value = field === "email" ? registration.email : this.vault.get(this.secretKey(agent, origin));
    if (!value) throw new Error("Account credential is unavailable.");
    await fill(value);
  }
  private async sync(agent: string): Promise<void> {
    const previous = this.syncs.get(agent);
    if (previous) return previous;
    const pending = this.syncInbox(agent).finally(() => this.syncs.delete(agent));
    this.syncs.set(agent, pending);
    return pending;
  }
  private async syncInbox(agent: string) {
    const { email } = await this.ensureInbox(agent);
    const { config, token } = this.connection();
    const inbox = this.db.prepare<[string], Inbox>("SELECT * FROM agent_inboxes WHERE agent=?").get(agent)!;
    let cursor = inbox.cursor;
    for (let page = 0; page < 10; page++) {
      const result = config.endpoint === hostedOrigin
        ? await this.hosted(token).messages(inbox.username, cursor, id =>
          !!this.db.prepare("SELECT 1 FROM mail_messages WHERE agent=? AND id=?").get(agent, digest(id)))
        : object(await this.request(config.endpoint, token, `/v1/inboxes/${inbox.username}/messages${cursor ? "?after=" + encodeURIComponent(cursor) : ""}`));
      if (!Array.isArray(result.messages) || result.messages.length > 100 || typeof result.more !== "boolean") throw new Error("Invalid mail page.");
      const next = bounded(result.cursor, 256);
      if (result.more && next === cursor) throw new Error("Mail cursor did not advance.");
      for (const entry of result.messages) {
        const m = object(entry);
        const message: Message = { id: bounded(m.id, 256), to: bounded(m.to, 320).toLowerCase(),
          from: bounded(m.from, 320).toLowerCase(), subject: bounded(m.subject, 500), text: typeof m.text === "string" ? m.text.slice(0, 32_000) : "" };
        if (message.to !== email) continue;
        const id = digest(message.id);
        if (this.db.prepare("SELECT 1 FROM mail_messages WHERE agent=? AND id=?").get(agent, id)) continue;
        const registrations = this.db.prepare<[string], Registration>("SELECT * FROM registrations WHERE agent=? AND state='pending'").all(agent);
        let sensitive = /confirm|verify|verification|activate|one.time|password|sign.in|account|registration|security|\b(?:code|otp|token)\b/i.test(message.subject) ||
          /\b(?:password|passcode|verification code|access token|api key)\s*[:=]/i.test(message.text) ||
          registrations.some(registration => registration.email === email &&
            message.from.endsWith("@" + new URL(registration.origin).hostname));
        for (const registration of registrations) {
          const host = new URL(registration.origin).hostname;
          if (registration.expires <= Date.now() || registration.email !== email ||
              !message.from.endsWith("@" + host) || !/confirm|verify|verification|activate/i.test(message.subject)) continue;
          const links = message.text.match(/https:\/\/[^\s<>"']+/g) ?? [];
          const matching = links.filter(link => {
            try { const url = new URL(link); return url.origin === registration.origin && !url.username && !url.password &&
              /confirm|verify|activate/i.test(url.pathname) && !url.hash; } catch { return false; }
          });
          if (matching.length === 1) {
            this.vault.put("confirmation:" + this.secretKey(agent, registration.origin), matching[0]);
            sensitive = true;
          }
        }
        const clean = (value: string) => value.replace(/https?:\/\/\S+/gi, "[link withheld]").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
        this.db.prepare("INSERT OR IGNORE INTO mail_messages VALUES (?,?,?,?,?)").run(agent, id,
          sensitive ? "" : clean(message.from), sensitive ? "Protected account confirmation" : clean(message.subject),
          sensitive ? "" : clean(message.text).slice(0, 8000));
      }
      this.db.prepare("UPDATE agent_inboxes SET cursor=? WHERE agent=?").run(next, agent);
      cursor = next;
      if (!result.more) return;
    }
    throw new Error("Mail catch-up is incomplete. Retry to continue.");
  }
  async read(agent: string) {
    this.assertAgent(agent);
    await this.sync(agent);
    return this.db.prepare<[string], { id: string; sender: string; subject: string; body: string }>(
      "SELECT id,sender,subject,body FROM mail_messages WHERE agent=? ORDER BY rowid DESC LIMIT 30").all(agent);
  }
  prepareDraft(scope: { agentId: string; conversationId: string; jobId: string }, to: string, subject: string, body: string) {
    this.assertAgent(scope.agentId);
    if (!/^[a-z0-9.!#$%&'*+/=?^`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(to) ||
        to.length > 320 || !subject.trim() || subject.length > 300 || /[\r\n]/.test(subject) ||
        !body.trim() || body.length > 6000) throw new Error("Invalid draft.");
    to = to.toLowerCase();
    const fingerprint = digest(JSON.stringify([to, subject, body]));
    const id = randomUUID();
    this.db.prepare("INSERT OR IGNORE INTO agent_drafts VALUES (?,?,?,?,?,?,?,'draft',?)")
      .run(id, scope.agentId, scope.conversationId, scope.jobId, to, subject, body, fingerprint);
    const draft = this.db.prepare<[string, string], { id: string; conversation: string; job: string }>(
      "SELECT id,conversation,job FROM agent_drafts WHERE agent=? AND fingerprint=?").get(scope.agentId, fingerprint)!;
    if (draft.conversation !== scope.conversationId || draft.job !== scope.jobId) throw new Error("A matching draft already exists. Review its outcome.");
    return draft.id;
  }
  async sendDraft(scope: { agentId: string; conversationId: string; jobId: string }, id: string,
    authorize: (draft: { id: string; to: string; subject: string; body: string; jobId: string; threadId: null }, mailbox: string) => void) {
    this.assertAgent(scope.agentId);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error("Invalid draft.");
    const inbox = await this.ensureInbox(scope.agentId);
    const { config, token } = this.connection();
    if (!config.outbound) throw new Error("Outbound delivery is unavailable.");
    const draft = this.db.prepare<[string, string, string, string], { id: string; recipient: string; subject: string; body: string; state: string }>(
      "SELECT * FROM agent_drafts WHERE id=? AND agent=? AND conversation=? AND job=?").get(id, scope.agentId, scope.conversationId, scope.jobId);
    if (!draft) throw new Error("Draft is outside this work.");
    authorize({ id, to: draft.recipient, subject: draft.subject, body: draft.body, jobId: scope.jobId, threadId: null }, inbox.email);
    const username = this.db.prepare<[string], { username: string }>("SELECT username FROM agent_inboxes WHERE agent=?").get(scope.agentId)!.username;
    const path = "/v1/inboxes/" + username + "/send";
    if (draft.state !== "draft") {
      const receipt = object(await this.request(config.endpoint, token, path + "/" + id));
      if (receipt.state === "sent" && typeof receipt.receipt === "string") {
        this.db.prepare("UPDATE agent_drafts SET state='sent' WHERE id=?").run(id);
        return "sent";
      }
      return "unconfirmed";
    }
    const claim = this.db.prepare("UPDATE agent_drafts SET state='pending' WHERE id=? AND state='draft'").run(id);
    if (claim.changes !== 1) throw new Error("Send is already pending.");
    const receipt = object(await this.request(config.endpoint, token, path, "POST",
      { id, to: draft.recipient, subject: draft.subject, text: draft.body }));
    if (receipt.state === "sent" && typeof receipt.receipt === "string") {
      this.db.prepare("UPDATE agent_drafts SET state='sent' WHERE id=?").run(id);
      return "sent";
    }
    return "unconfirmed";
  }
  async useConfirmation(agent: string, rawOrigin: string, use: (value: string) => Promise<void>) {
    this.assertAgent(agent);
    const origin = serviceOrigin(rawOrigin);
    let registration = this.registration(agent, origin);
    if (!registration || registration.state !== "pending" || registration.expires <= Date.now()) throw new Error("No pending confirmation for this account.");
    await this.sync(agent);
    const key = "confirmation:" + this.secretKey(agent, origin);
    const value = this.vault.get(key);
    if (!value) throw new Error("Confirmation has not arrived.");
    // Claim before invoking the browser. An interrupted effect must be reviewed.
    const claim = this.db.prepare("UPDATE registrations SET state='review' WHERE agent=? AND origin=? AND state='pending' AND expires>?")
      .run(agent, origin, Date.now());
    if (claim.changes !== 1) throw new Error("Confirmation requires review.");
    await use(value);
    this.vault.remove(key);
    this.db.prepare("UPDATE registrations SET state='confirmed' WHERE agent=? AND origin=?").run(agent, origin);
  }
}

let singleton: AgentMail | undefined;
export function agentMail() {
  return singleton ??= new AgentMail({ isActiveAgent: id => agentIds().includes(id) });
}

// Reconnect only the original provider. The transferred database remains
// read-only while the isolated handover listener verifies the credential.
export async function reconnectHostAgentInbox(token: string, approved: boolean) {
  const { expectedInboxIdentity, saveVerifiedInboxToken } = await import("../host-private-state.js");
  const root = fleetDirectory(), expected = expectedInboxIdentity(root);
  if (!approved || !expected || !token || token.length > 4096 || /[\x00-\x20\x7f]/.test(token) || digest(token) !== expected.tokenHash)
    throw new Error("Approve and enter the original Agent inbox credential.");
  const db = new Database(join(root, "agent-mail.db"), { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare<[], { config: string }>("SELECT config FROM mail_connection WHERE id=1").get();
    const config = row && JSON.parse(row.config) as Connection | undefined;
    if (!config || config.endpoint !== expected.endpoint || config.domain !== expected.domain) throw new Error("Agent inbox identity changed.");
    const request = async (path: string, method = "GET", body?: unknown) => {
      const response = await agentGatewayFetch(serviceOrigin(config.endpoint) + path, {
        method, redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Agent inbox verification failed.");
      const text = await response.text();
      if (text.length > 1_000_000) throw new Error("Agent inbox response exceeds the limit.");
      return JSON.parse(text) as unknown;
    };
    if (config.endpoint === hostedOrigin) {
      const saved = db.prepare<[], string>("SELECT username FROM agent_inboxes WHERE email IS NOT NULL").pluck().all();
      await hostedInboxes(request).check(saved);
    } else {
      const proof = providerConnection(await request("/v1/connection"));
      if (proof.domain !== expected.domain) throw new Error("Agent inbox domain changed.");
    }
    saveVerifiedInboxToken(root, token);
  } finally { db.close(); }
}
