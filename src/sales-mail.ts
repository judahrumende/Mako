import { createHash, randomBytes } from "node:crypto";
import { privateRead, privateWrite } from "./inference/chatgpt-session.js";

const storage = "sales-mail-session.json";
const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
const returnPath = "/work?view=sales";
const maxText = 24_000;
const maxOutgoingText = 90_000;

interface Client {
  clientId: string;
  clientSecret: string;
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface Session extends Client, Tokens {
  email: string;
}

interface Authorization extends Client {
  state: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
}

interface OutgoingMail {
  to: string;
  subject: string;
  body: string;
  messageId: string;
  threadId?: string;
}

interface SalesMessage {
  id: string;
  from: string;
  text: string;
  receivedAt: number;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid Gmail data.");
  }
  return Object.fromEntries(Object.entries(value));
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 8192 && !/[\s\x00-\x1f\x7f]/.test(value);
}

function emailAddress(value: unknown): value is string {
  return nonempty(value) && value.length <= 254 &&
    /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)+$/.test(value) &&
    value.indexOf("@") <= 64;
}

function gmailId(value: unknown): value is string {
  return nonempty(value) && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function parseJson(value: string): Record<string, unknown> {
  try {
    return object(JSON.parse(value));
  } catch {
    throw new Error("Invalid Gmail data.");
  }
}

function session(): Session | undefined {
  const raw = privateRead(storage);
  if (!raw) return;
  const { clientId, clientSecret, accessToken, refreshToken, expiresAt, email } = parseJson(raw);
  if (!nonempty(clientId) || !nonempty(clientSecret) || !nonempty(accessToken) || !nonempty(refreshToken) ||
    typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || !emailAddress(email)) {
    throw new Error("Invalid Gmail connection. Reconnect Gmail.");
  }
  return { clientId, clientSecret, accessToken, refreshToken, expiresAt, email };
}

export function mailStatus(): { connected: boolean; email: string | null } {
  try {
    const saved = session();
    if (saved) return { connected: true, email: saved.email.toLowerCase() };
  } catch {
    return { connected: false, email: null };
  }
  return { connected: false, email: null };
}

let pending: Authorization | undefined;

export function beginMailSignIn(origin: string, clientId: string, clientSecret: string): string {
  if (!nonempty(origin) || !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/?$/.test(origin)) {
    throw new Error("Gmail sign-in requires the local dashboard.");
  }
  const local = new URL(origin);
  if (!nonempty(clientId) || !nonempty(clientSecret)) throw new Error("Enter your Google desktop client ID and secret.");
  const attempt = {
    clientId, clientSecret,
    state: randomBytes(32).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
    redirectUri: `${local.origin}/auth/gmail/callback`,
    expiresAt: Date.now() + 10 * 60_000,
  };
  pending = attempt;
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: attempt.redirectUri, response_type: "code",
    scope: scopes.join(" "), access_type: "offline", prompt: "consent",
    state: attempt.state, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
  });
  const previous = mailStatus();
  if (previous.email) params.set("login_hint", previous.email);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function requestJson(url: string, init: RequestInit, limit = 64_000): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Gmail request failed (${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error("Gmail response exceeds the local reading limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return parseJson(Buffer.concat(chunks).toString("utf8"));
}

async function exchange(client: Client, params: Record<string, string>, priorRefresh?: string): Promise<Tokens> {
  const data = await requestJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ ...params, client_id: client.clientId, client_secret: client.clientSecret }),
  });
  const { access_token, expires_in, token_type, scope } = data;
  const refreshToken = data.refresh_token ?? priorRefresh;
  if (!nonempty(access_token) || !nonempty(refreshToken) || typeof expires_in !== "number" ||
    !Number.isSafeInteger(expires_in) || expires_in <= 0 || expires_in > 86_400 ||
    typeof token_type !== "string" || token_type.toLowerCase() !== "bearer" ||
    (scope === undefined ? !priorRefresh : typeof scope !== "string" || !scopes.every(s => scope.split(/\s+/).includes(s)))) {
    throw new Error("Gmail send and read permissions are required.");
  }
  return { accessToken: access_token, refreshToken, expiresAt: Date.now() + expires_in * 1000 };
}

let credentialQueue: Promise<unknown> = Promise.resolve();

function withCredentials<T>(operation: () => Promise<T>): Promise<T> {
  const task = credentialQueue.then(operation);
  credentialQueue = task.catch(() => undefined);
  return task;
}

export async function completeMailSignIn(query: URLSearchParams): Promise<string> {
  const attempt = pending;
  if (!attempt || attempt.expiresAt < Date.now() || query.getAll("state").length !== 1 || query.get("state") !== attempt.state) {
    throw new Error("Gmail sign-in expired or did not match.");
  }
  pending = undefined;
  if (query.has("error")) return returnPath;
  const code = query.get("code");
  if (!nonempty(code) || query.getAll("code").length !== 1) throw new Error("Invalid Gmail sign-in response.");
  return withCredentials(async () => {
    const tokens = await exchange(attempt, {
      grant_type: "authorization_code", code, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier,
    });
    const profile = await requestJson(`${gmail}/profile`, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (!emailAddress(profile.emailAddress)) throw new Error("Could not identify the Gmail mailbox.");
    const previous = mailStatus();
    if (previous.email && previous.email.toLowerCase() !== profile.emailAddress.toLowerCase()) {
      throw new Error("Reconnect the same Gmail mailbox to keep your sales threads associated.");
    }
    privateWrite(storage, JSON.stringify({
      ...tokens, clientId: attempt.clientId, clientSecret: attempt.clientSecret, email: profile.emailAddress,
    } satisfies Session));
    return returnPath;
  });
}

function access(): Promise<Session> {
  return withCredentials(async () => {
    const saved = session();
    if (!saved) throw new Error("Connect Gmail first.");
    if (saved.expiresAt > Date.now() + 60_000) return saved;
    const tokens = await exchange(saved, { grant_type: "refresh_token", refresh_token: saved.refreshToken }, saved.refreshToken);
    const renewed = { ...saved, ...tokens };
    privateWrite(storage, JSON.stringify(renewed));
    return renewed;
  });
}

function header(payload: Record<string, unknown>, name: string): string {
  if (!Array.isArray(payload.headers)) return "";
  for (const value of payload.headers) {
    const field = object(value);
    if (typeof field.name === "string" && field.name.toLowerCase() === name && typeof field.value === "string") return field.value;
  }
  return "";
}

function messageId(value: string): string {
  if (!nonempty(value)) throw new Error("Invalid mail message ID.");
  const id = value.replace(/^<([^<>]+)>$/, "$1");
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return `<${id}@archipelago.local>`;
  if (emailAddress(id)) return `<${id}>`;
  throw new Error("Invalid mail message ID.");
}

function encodedSubject(subject: string): string {
  if (/^[\x20-\x7e]+$/.test(subject)) return subject;
  const chunks: string[] = [];
  let chunk = "";
  for (const char of subject) {
    if (Buffer.byteLength(chunk + char) > 42) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) chunks.push(chunk);
  return chunks.map(value => `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=`).join("\r\n ");
}

function threadUrl(id: string, format: "full" | "metadata"): string {
  if (!gmailId(id)) throw new Error("Invalid sales thread ID.");
  const params = new URLSearchParams({ format });
  if (format === "metadata") params.append("metadataHeaders", "Message-ID");
  return `${gmail}/threads/${id}?${params}`;
}

function threadMessages(data: Record<string, unknown>, threadId: string): Record<string, unknown>[] {
  if (data.id !== threadId || !Array.isArray(data.messages) || !data.messages.length || data.messages.length > 200) {
    throw new Error("Invalid or oversized Gmail sales thread.");
  }
  return data.messages.map(object).filter(message => !Array.isArray(message.labelIds) || !message.labelIds.includes("DRAFT"));
}

export async function sendSalesMail(input: OutgoingMail): Promise<{ id: string; threadId: string }> {
  if (!emailAddress(input.to)) throw new Error("Enter exactly one recipient email address.");
  if (typeof input.subject !== "string" || !input.subject.trim() || input.subject.length > 300 ||
    /[\x00-\x1f\x7f]/.test(input.subject)) throw new Error("Invalid email subject.");
  if (typeof input.body !== "string" || !input.body.trim() || input.body.length > maxOutgoingText ||
    typeof input.messageId !== "string") throw new Error("Invalid email message.");
  const id = messageId(input.messageId);
  const thread = input.threadId === undefined ? undefined : threadUrl(input.threadId, "metadata");
  const saved = await access();
  const authorization = { Authorization: `Bearer ${saved.accessToken}` };
  const headers = [
    `From: ${saved.email}`, `To: ${input.to}`, `Subject: ${encodedSubject(input.subject)}`,
    `Message-ID: ${id}`, `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64",
  ];
  if (thread && input.threadId) {
    const messages = threadMessages(await requestJson(thread, { headers: authorization }, 1_000_000), input.threadId);
    if (!messages.length) throw new Error("Cannot identify the prior sales message.");
    const prior = header(object(messages[messages.length - 1].payload), "message-id");
    if (!prior.startsWith("<") || !prior.endsWith(">")) throw new Error("Cannot identify the prior sales message.");
    const reference = messageId(prior);
    headers.push(`In-Reply-To: ${reference}`, `References: ${reference}`);
  }
  const body = Buffer.from(input.body.replace(/\r\n|\r|\n/g, "\r\n"), "utf8").toString("base64");
  const mime = `${headers.join("\r\n")}\r\n\r\n${body.match(/.{1,76}/g)?.join("\r\n")}\r\n`;
  try {
    const data = await requestJson(`${gmail}/messages/send`, {
      method: "POST", headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url"), ...(input.threadId ? { threadId: input.threadId } : {}) }),
    });
    if (!gmailId(data.id) || !gmailId(data.threadId) || input.threadId && data.threadId !== input.threadId) {
      throw new Error("Unexpected Gmail send result.");
    }
    return { id: data.id, threadId: data.threadId };
  } catch {
    throw new Error("Gmail could not confirm the send. Check Sent mail before approving any replacement.");
  }
}

function plainText(part: Record<string, unknown>, remaining: number, depth = 0): string {
  if (remaining <= 0 || depth > 12 || part.filename ||
    /^attachment\b/i.test(header(part, "content-disposition"))) return "";
  if (part.mimeType === "text/plain") {
    const body = object(part.body ?? {});
    if (typeof body.data !== "string" || body.attachmentId) return "";
    return Buffer.from(body.data.slice(0, remaining * 4), "base64url").toString("utf8").slice(0, remaining);
  }
  if (typeof part.mimeType !== "string" || !part.mimeType.startsWith("multipart/") || !Array.isArray(part.parts)) return "";
  let result = "";
  for (const child of part.parts) {
    const text = plainText(object(child), remaining - result.length, depth + 1);
    if (text) result += (result ? "\n" : "") + text;
    if (result.length >= remaining || part.mimeType === "multipart/alternative" && result) break;
  }
  return result.slice(0, remaining);
}

function fromAddress(payload: Record<string, unknown>): string {
  const from = header(payload, "from").trim();
  if (emailAddress(from)) return from;
  const address = /^[^<>]*<([^<>]+)>$/.exec(from)?.[1];
  return emailAddress(address) ? address : "";
}

export async function readSalesThread(threadId: string): Promise<SalesMessage[]> {
  const url = threadUrl(threadId, "full");
  const saved = await access();
  const data = await requestJson(url, { headers: { Authorization: `Bearer ${saved.accessToken}` } }, 4_000_000);
  return threadMessages(data, threadId).map(message => {
    const receivedAt = typeof message.internalDate === "string" && /^\d+$/.test(message.internalDate)
      ? Number(message.internalDate) : NaN;
    if (!gmailId(message.id) || !Number.isSafeInteger(receivedAt)) throw new Error("Invalid Gmail sales message.");
    const payload = object(message.payload);
    const text = plainText(payload, maxText);
    const snippet = typeof message.snippet === "string" ? message.snippet.slice(0, 1000).trim() : "";
    return {
      id: message.id, from: fromAddress(payload),
      text: text || (snippet ? `${snippet}\n[Preview only. Review the complete message in Gmail.]` : ""), receivedAt,
    };
  });
}

export async function confirmSentMail(input: Pick<OutgoingMail, "to" | "subject" | "body" | "messageId">) {
  if (!emailAddress(input.to)) throw new Error("Invalid sales recipient.");
  const saved = await access();
  const id = messageId(input.messageId);
  const headers = { Authorization: `Bearer ${saved.accessToken}` };
  const query = new URLSearchParams({ q: `in:sent rfc822msgid:${id.slice(1, -1)}`, maxResults: "2" });
  const result = await requestJson(`${gmail}/messages?${query}`, { headers });
  if (!Array.isArray(result.messages) || result.messages.length !== 1) return null;
  const candidate = object(result.messages[0]);
  if (!gmailId(candidate.id)) return null;
  const response = await requestJson(`${gmail}/messages/${candidate.id}?format=full`, { headers }, 1_000_000);
  if (!gmailId(response.id) || !gmailId(response.threadId) || response.id !== candidate.id ||
      !Array.isArray(response.labelIds) || !response.labelIds.includes("SENT")) return null;
  const payload = object(response.payload);
  const normalize = (value: string) => value.replace(/\r\n|\r/g, "\n").trim();
  if (header(payload, "message-id") !== id || header(payload, "to").toLowerCase() !== input.to.toLowerCase() ||
      fromAddress(payload).toLowerCase() !== saved.email.toLowerCase() ||
      header(payload, "subject") !== input.subject ||
      normalize(plainText(payload, maxOutgoingText)) !== normalize(input.body)) return null;
  return { id: response.id, threadId: response.threadId };
}
