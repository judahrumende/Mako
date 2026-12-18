import { createHash, randomBytes } from "node:crypto";
import { onlineFetch, requireOnline } from "./state/connectivity.js";
import { privateRead, privateWrite } from "./inference/chatgpt-session.js";
import { canPreviewUnidentifiedMail, commercialThreads, requiresCommercialMailReview } from "./sales.js";
import { commercialMailAddressKey } from "./sales-retention.js";
import { mailNotice } from "./sales-permission.js";
import { maxOutgoingText } from "./sales-store.js";
import { accessRejected, connectionEvidence } from "./connection-evidence.js";
import { requireHostServiceIdentity } from "./host-service-identities.js";

const storage = "sales-mail-session.json";
const scopes = ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"];
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
const tokenUrl = "https://oauth2.googleapis.com/token";
export type MailSignInDestination = "sales" | "setup";
const destinations = {
  sales: "/work?view=sales#gmail-connection",
  setup: "/agents/new/chief-of-staff",
};
const maxText = 24_000;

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
  check?: MailCheck;
}

interface MailCheck {
  state: "connected" | "expired" | "unavailable";
  at: number;
}

interface Authorization extends Client {
  state: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
  destination: MailSignInDestination;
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
  subject: string;
  text: string;
  receivedAt: number;
  notice?: ReturnType<typeof mailNotice>;
  gmailFailure?: ReturnType<typeof deliveryFailure>;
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
  const { clientId, clientSecret, accessToken, refreshToken, expiresAt, email, check } = parseJson(raw);
  if (!nonempty(clientId) || !nonempty(clientSecret) || !nonempty(accessToken) || !nonempty(refreshToken) ||
    typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || !emailAddress(email)) {
    throw new Error("Invalid Gmail connection. Reconnect Gmail.");
  }
  const record = check === undefined ? undefined : object(check);
  let observation: MailCheck | undefined;
  if (record) {
    const { state, at } = record;
    if ((state !== "connected" && state !== "expired" && state !== "unavailable") ||
        typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) {
      throw new Error("Invalid Gmail connection. Reconnect Gmail.");
    }
    observation = { state, at };
  }
  return { clientId, clientSecret, accessToken, refreshToken, expiresAt, email, check: observation };
}

function gmailEvidence(saved: Session) {
  return connectionEvidence("gmail", saved.email, saved.clientId, saved.clientSecret, saved.accessToken, saved.refreshToken);
}

export function gmailHealth() {
  const saved = session();
  if (saved) return gmailEvidence(saved).status(saved.expiresAt <= Date.now());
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

export function sharedMailConnection() {
  let saved: Session | undefined;
  try {
    saved = session();
  } catch {
    return { state: "unavailable", configured: false, email: null, grantedScopes: [], checkedAt: null,
      expiresAt: null, detail: "The saved Gmail connection could not be read. Reconnect Gmail." };
  }
  if (!saved) return { state: "disconnected", configured: false, email: null, grantedScopes: [],
    checkedAt: null, expiresAt: null, detail: "No Gmail mailbox has been authorized." };
  const state = saved.check?.state === "unavailable" || saved.check?.state === "expired" ? saved.check.state
    : saved.expiresAt <= Date.now() ? "expired" : saved.check?.state ?? "unverified";
  const detail = {
    connected: "Gmail access was confirmed. Permission and access may change before the next check.",
    expired: "The access token expired or Gmail rejected access. Check access or reconnect the same mailbox.",
    unavailable: "The last access check could not confirm Gmail. Your saved mailbox is retained.",
    unverified: "A mailbox is saved from earlier setup. Check Gmail access to confirm its current status.",
  }[state];
  return { state, configured: true, email: saved.email.toLowerCase(), grantedScopes: [...scopes],
    checkedAt: saved.check?.at ?? null, expiresAt: saved.expiresAt, detail };
}

let pending: Authorization | undefined;

export function beginMailSignIn(origin: string, clientId: string, clientSecret: string,
  destination: MailSignInDestination = "sales"): string {
  requireOnline();
  if (!nonempty(origin) || !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/?$/.test(origin)) {
    throw new Error("Gmail sign-in requires the local dashboard.");
  }
  const local = new URL(origin);
  if (!clientId && !clientSecret) {
    const saved = session();
    if (saved) ({ clientId, clientSecret } = saved);
  }
  if (!nonempty(clientId) || !nonempty(clientSecret)) throw new Error("Enter your Google desktop client ID and secret.");
  const attempt = {
    clientId, clientSecret,
    state: randomBytes(32).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
    redirectUri: `${local.origin}/auth/gmail/callback`,
    expiresAt: Date.now() + 10 * 60_000, destination,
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

class GmailRequestError extends Error {
  constructor(readonly status: number, readonly invalidGrant = false) {
    super(`Gmail request failed (${status}).`);
  }

  get accessRejected() {
    return accessRejected(this.status) || this.invalidGrant;
  }
}

async function requestJson(url: string, init: RequestInit, limit = 64_000): Promise<Record<string, unknown>> {
  const response = await onlineFetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    if (url === tokenUrl && response.status === 400 && response.body) {
      const error = await readJsonBody(response.body, limit).catch(() => undefined);
      throw new GmailRequestError(response.status, error?.error === "invalid_grant");
    }
    await response.body?.cancel();
    throw new GmailRequestError(response.status);
  }
  if (!response.body) throw new GmailRequestError(response.status);
  return readJsonBody(response.body, limit);
}

async function readJsonBody(body: ReadableStream<Uint8Array>, limit: number): Promise<Record<string, unknown>> {
  const reader = body.getReader();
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
  const data = await requestJson(tokenUrl, {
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
  const destination = new URL(destinations[attempt.destination], attempt.redirectUri);
  const finish = (outcome: "connected" | "denied" | "failed") => {
    destination.searchParams.set("gmail", outcome);
    return destination.pathname + destination.search + destination.hash;
  };
  if (query.has("error")) return finish("denied");
  const code = query.get("code");
  if (!nonempty(code) || query.getAll("code").length !== 1) return finish("failed");
  try {
    await withCredentials(async () => {
      const tokens = await exchange(attempt, {
        grant_type: "authorization_code", code, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier,
      });
      const profile = await requestJson(`${gmail}/profile`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!emailAddress(profile.emailAddress)) throw new Error("Could not identify the Gmail mailbox.");
      requireHostServiceIdentity("gmail", profile.emailAddress);
      const previous = mailStatus();
      if (previous.email && previous.email.toLowerCase() !== profile.emailAddress.toLowerCase()) {
        throw new Error("Reconnect the same Gmail mailbox to keep your sales threads associated.");
      }
      const saved: Session = {
        ...tokens, clientId: attempt.clientId, clientSecret: attempt.clientSecret, email: profile.emailAddress,
        check: { state: "connected", at: Date.now() },
      };
      privateWrite(storage, JSON.stringify(saved));
      gmailEvidence(saved).record("verified");
    });
    return finish("connected");
  } catch {
    return finish("failed");
  }
}

function failedMailCheck(saved: Session, error: unknown) {
  const rejected = error instanceof GmailRequestError && error.accessRejected;
  gmailEvidence(saved).record(rejected ? "rejected" : "unavailable");
  privateWrite(storage, JSON.stringify({ ...saved, check: {
    state: rejected ? "expired" : "unavailable", at: Date.now(),
  } } satisfies Session));
}

async function renewAccess(saved: Session): Promise<Session> {
  if (saved.expiresAt > Date.now() + 60_000) return saved;
  const tokens = await exchange(saved, { grant_type: "refresh_token", refresh_token: saved.refreshToken }, saved.refreshToken);
  const renewed = { ...saved, ...tokens, check: { state: "connected", at: Date.now() } } satisfies Session;
  privateWrite(storage, JSON.stringify(renewed));
  return renewed;
}

export function checkMailConnection() {
  return withCredentials(async () => {
    const saved = session();
    if (!saved) throw new Error("Connect Gmail first.");
    let current = saved;
    try {
      current = await renewAccess(saved);
      const profile = await requestJson(`${gmail}/profile`, {
        headers: { Authorization: `Bearer ${current.accessToken}` },
      });
      if (!emailAddress(profile.emailAddress) || profile.emailAddress.toLowerCase() !== saved.email.toLowerCase()) {
        throw new Error("Gmail mailbox identity could not be confirmed.");
      }
      privateWrite(storage, JSON.stringify({ ...current, check: { state: "connected", at: Date.now() } } satisfies Session));
      gmailEvidence(current).record("verified");
    } catch (error) {
      failedMailCheck(current, error);
    }
    return sharedMailConnection();
  });
}

function access(): Promise<Session> {
  return withCredentials(async () => {
    const saved = session();
    if (!saved) throw new Error("Connect Gmail first.");
    try {
      return await renewAccess(saved);
    } catch (error) {
      failedMailCheck(saved, error);
      throw error;
    }
  });
}

async function requestSalesJson(saved: Session, url: string, init: RequestInit, limit?: number) {
  try {
    return await requestJson(url, init, limit);
  } catch (error) {
    if (error instanceof GmailRequestError && error.accessRejected) {
      await withCurrentMailSession(saved, current => failedMailCheck(current, error)).catch(() => undefined);
    } else {
      gmailEvidence(saved).record("unavailable");
    }
    throw error;
  }
}

function withCurrentMailSession(saved: Session, update: (current: Session) => void) {
  return withCredentials(async () => {
    const current = session();
    if (current && current.accessToken === saved.accessToken && current.refreshToken === saved.refreshToken &&
        current.expiresAt === saved.expiresAt && current.clientId === saved.clientId &&
        current.clientSecret === saved.clientSecret && current.email === saved.email) {
      update(current);
    }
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

function threadUrl(id: string): string {
  if (!gmailId(id)) throw new Error("Invalid sales thread ID.");
  return `${gmail}/threads/${id}?format=full`;
}

function threadMessages(data: Record<string, unknown>, threadId: string): Record<string, unknown>[] {
  if (data.id !== threadId || !Array.isArray(data.messages) || !data.messages.length || data.messages.length > 200) {
    throw new Error("Invalid or oversized Gmail sales thread.");
  }
  const messages = data.messages.map(object);
  if (messages.some(message => message.threadId !== undefined && message.threadId !== threadId)) {
    throw new Error("Unexpected Gmail message thread.");
  }
  return messages.filter(message => !Array.isArray(message.labelIds) || !message.labelIds.includes("DRAFT"));
}

function validateOutgoingMail(input: OutgoingMail) {
  if (!emailAddress(input.to)) throw new Error("Enter exactly one recipient email address.");
  if (typeof input.subject !== "string" || !input.subject.trim() || input.subject.length > 300 ||
    /[\x00-\x1f\x7f]/.test(input.subject)) throw new Error("Invalid email subject.");
  if (typeof input.body !== "string" || !input.body.trim() || input.body.length > maxOutgoingText ||
    typeof input.messageId !== "string") throw new Error("Invalid email message.");
  const id = messageId(input.messageId);
  return id;
}

function outgoingHeaders(input: OutgoingMail, saved: Session, id: string) {
  return [
    `From: ${saved.email}`, `To: ${input.to}`, `Subject: ${encodedSubject(input.subject)}`,
    `Message-ID: ${id}`, `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64",
  ];
}

async function postMail(saved: Session, input: OutgoingMail, headers: string[]) {
  const body = Buffer.from(input.body.replace(/\r\n|\r|\n/g, "\r\n"), "utf8").toString("base64");
  const mime = `${headers.join("\r\n")}\r\n\r\n${body.match(/.{1,76}/g)?.join("\r\n")}\r\n`;
  const data = await requestSalesJson(saved, `${gmail}/messages/send`, {
    method: "POST", headers: { Authorization: `Bearer ${saved.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url"), ...(input.threadId ? { threadId: input.threadId } : {}) }),
  });
  if (!gmailId(data.id) || !gmailId(data.threadId) || input.threadId && data.threadId !== input.threadId) {
    throw new Error("Unexpected Gmail send result.");
  }
  gmailEvidence(saved).record("verified", "Mail send");
  return { id: data.id, threadId: data.threadId };
}

export async function sendSalesMail(input: OutgoingMail & {
  sender: string; inspect?: (messages: SalesMessage[]) => void; beforeSend: () => void;
}): Promise<{ id: string; threadId: string }> {
  const id = validateOutgoingMail(input);
  const thread = input.threadId === undefined ? undefined : threadUrl(input.threadId);
  const saved = await access();
  if (saved.email !== input.sender) throw new Error("Use the approved sender mailbox.");
  const authorization = { Authorization: `Bearer ${saved.accessToken}` };
  const headers = outgoingHeaders(input, saved, id);
  if (thread && input.threadId) {
    const messages = threadMessages(await requestSalesJson(saved, thread, { headers: authorization }, 4_000_000), input.threadId);
    const recipient = commercialMailAddressKey(input.to);
    const parsed = messages.map(salesMessage);
    input.inspect?.(parsed.filter(message => message.notice === "bounce" || commercialMailAddressKey(message.from) === recipient));
    const latest = parsed.at(-1);
    if (!latest || latest.notice || ![saved.email.toLowerCase(), input.to].includes(latest.from.toLowerCase())) {
      throw new Error("Check the original buyer and permission before replying to this thread.");
    }
    const prior = header(object(messages[messages.length - 1].payload), "message-id");
    if (!prior.startsWith("<") || !prior.endsWith(">")) throw new Error("Cannot identify the prior sales message.");
    const reference = messageId(prior);
    headers.push(`In-Reply-To: ${reference}`, `References: ${reference}`);
  }
  requireOnline();
  input.beforeSend();
  try {
    return await postMail(saved, input, headers);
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

export class OrdinaryMailAccessError extends Error {}

export class OrdinaryMailRejected extends Error {}

async function ordinaryAccess(mailbox: string) {
  let saved: Session;
  try { saved = await access(); }
  catch { throw new OrdinaryMailAccessError("Gmail access could not be confirmed. Connect or reconnect Gmail."); }
  if (saved.email.toLowerCase() !== mailbox) throw new OrdinaryMailAccessError("The draft belongs to a different Gmail mailbox.");
  return saved;
}

type ReplyEvidence = { participants: string[]; text: string; priorMessageIds: string[] };

export async function sendOrdinaryMail(input: OutgoingMail & { mailbox: string; anchor?: string },
  beforeSend: (reply: ReplyEvidence) => void) {
  const id = validateOutgoingMail(input);
  const saved = await ordinaryAccess(input.mailbox);
  const headers = outgoingHeaders(input, saved, id);
  const reply: ReplyEvidence = { participants: [], text: "", priorMessageIds: [] };
  if (input.threadId) {
    const response = await requestSalesJson(saved, threadUrl(input.threadId),
      { headers: { Authorization: `Bearer ${saved.accessToken}` } }, 1_000_000);
    const messages = threadMessages(response, input.threadId);
    const latest = messages.at(-1);
    if (!latest || latest.id !== input.anchor || messages.some(message => !gmailId(message.id) || message.threadId !== input.threadId)) {
      throw new OrdinaryMailAccessError("The Gmail thread has changed. Read the current thread before replying.");
    }
    const payload = object(latest.payload);
    const participants = (part: Record<string, unknown>) =>
      [header(part, "to"), header(part, "cc")].flatMap(value => (value.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []))
        .filter(emailAddress).map(address => address.toLowerCase());
    const subjectKey = (value: string) => value.replace(/^(?:re:\s*)+/i, "").trim().toLowerCase();
    if (fromAddress(payload).toLowerCase() !== input.to.toLowerCase() ||
      input.to.toLowerCase() === input.mailbox || !participants(payload).includes(input.mailbox) ||
      subjectKey(header(payload, "subject")) !== subjectKey(input.subject)) {
      throw new OrdinaryMailAccessError("The reply must match the latest sender and subject of the read thread.");
    }
    for (const message of messages) {
      const part = object(message.payload);
      const from = fromAddress(part).toLowerCase();
      const text = plainText(part, maxText + 1);
      if (!from || !text || text.length > maxText) throw new OrdinaryMailAccessError("The thread intent cannot be confirmed. Use owner review.");
      reply.participants.push(from, ...participants(part));
      reply.text += `\n${header(part, "subject")}\n${text}`;
      const priorId = header(part, "message-id");
      if (priorId.startsWith("<") && priorId.endsWith(">")) reply.priorMessageIds.push(priorId.slice(1, -1));
    }
    const prior = header(payload, "message-id");
    if (!prior.startsWith("<") || !prior.endsWith(">")) throw new OrdinaryMailAccessError("The reply message identity cannot be confirmed.");
    const reference = messageId(prior);
    headers.push(`In-Reply-To: ${reference}`, `References: ${reference}`);
  }
  if (sharedMailConnection().email !== input.mailbox) throw new OrdinaryMailAccessError("The shared Gmail mailbox changed.");
  beforeSend(reply);
  try {
    return await postMail(saved, input, headers);
  } catch (error) {
    if (error instanceof GmailRequestError && error.accessRejected) {
      throw new OrdinaryMailRejected("Gmail rejected send access. Reconnect Gmail in Connectors.");
    }
    throw error;
  }
}

async function readOrdinaryMail<T extends object>(read: (saved: Session, headers: HeadersInit) => Promise<T>) {
  let saved: Session;
  try {
    saved = await access();
  } catch {
    throw new OrdinaryMailAccessError("Gmail access could not be confirmed. Connect or reconnect Gmail.");
  }
  try {
    const result = await read(saved, { Authorization: `Bearer ${saved.accessToken}` });
    gmailEvidence(saved).record("verified");
    await withCurrentMailSession(saved, current =>
      privateWrite(storage, JSON.stringify({ ...current, check: { state: "connected", at: Date.now() } } satisfies Session)));
    return { mailbox: saved.email.toLowerCase(), ...result };
  } catch (error) {
    if (error instanceof GmailRequestError && error.accessRejected) {
      throw new OrdinaryMailAccessError("Gmail rejected read access. Reconnect Gmail in Connectors.");
    }
    throw error;
  }
}

export type ReadPreview = { mailbox: string; historyId: string; from: string; text: string };

export function searchOrdinaryMail(query: string, previews?: ReadonlyMap<string, ReadPreview>) {
  return readOrdinaryMail(async (saved, headers) => {
    const params = new URLSearchParams({ q: query, maxResults: "5" });
    const data = await requestSalesJson(saved, `${gmail}/threads?${params}`, { headers });
    const found = data.threads ?? (data.resultSizeEstimate === 0 ? [] : null);
    if (!Array.isArray(found)) throw new Error("Invalid Gmail search response.");
    const allowUnidentified = canPreviewUnidentifiedMail();
    const threads = found.slice(0, 5).map(value => {
      const thread = object(value);
      if (!gmailId(thread.id)) throw new Error("Invalid Gmail thread reference.");
      const snippet = typeof thread.snippet === "string" ? thread.snippet.slice(0, 300) : "";
      if (allowUnidentified) return { threadId: thread.id, snippet };
      const read = previews?.get(thread.id);
      const allowed = read && read.mailbox === saved.email.toLowerCase() &&
        read.historyId === thread.historyId && read.text.includes(snippet) &&
        !requiresCommercialMailReview(saved.email, read.from, thread.id, read.text);
      return { threadId: thread.id, snippet: allowed ? snippet : "" };
    });
    const commercial = commercialThreads(saved.email, threads.map(item => item.threadId));
    return { threads: threads.filter(item => !commercial?.has(item.threadId)),
      hasMore: typeof data.nextPageToken === "string" || found.length > threads.length };
  });
}

export function readOrdinaryThread(threadId: string) {
  const url = threadUrl(threadId);
  return readOrdinaryMail(async (saved, headers) => {
    const restricted = "Use Sales for commercial correspondence.";
    if (commercialThreads(saved.email, [threadId])?.has(threadId)) throw new OrdinaryMailAccessError(restricted);
    const data = await requestSalesJson(saved, url, { headers }, 1_000_000);
    const found = threadMessages(data, threadId);
    const messages = found.slice(-5).map(message => {
      if (!gmailId(message.id) || message.threadId !== threadId) throw new Error("Invalid Gmail message reference.");
      const payload = object(message.payload);
      const text = plainText(payload, 1201);
      const preview = typeof message.snippet === "string" ? message.snippet.slice(0, 300) : "";
      const content = ["to", "cc", "bcc", "subject"].map(name => header(payload, name)).concat(text, preview).join("\n");
      if (requiresCommercialMailReview(saved.email, fromAddress(payload), threadId, content)) {
        throw new OrdinaryMailAccessError(restricted);
      }
      return {
        messageId: message.id, from: fromAddress(payload), subject: header(payload, "subject").slice(0, 300),
        receivedAt: typeof message.internalDate === "string" && /^\d{1,15}$/.test(message.internalDate) ? Number(message.internalDate) : null,
        text: text.slice(0, 1200) || preview,
        previewOnly: !text || text.length > 1200,
      };
    });
    const latest = messages.at(-1);
    const preview: ReadPreview | undefined = latest?.from && latest.from.toLowerCase() !== saved.email.toLowerCase() &&
      typeof data.historyId === "string" && /^\d{1,20}$/.test(data.historyId)
      ? { mailbox: saved.email.toLowerCase(), historyId: data.historyId, from: latest.from, text: latest.text }
      : undefined;
    return { threadId, messages, omittedMessages: found.length - messages.length, preview };
  });
}

function deliveryFailure(payload: Record<string, unknown>, from: string) {
  if (payload.mimeType !== "multipart/report" || !Array.isArray(payload.parts)) return;
  const domain = from.toLowerCase().split("@")[1];
  const auth = header(payload, "authentication-results").toLowerCase().split(";").map(part => part.trim());
  if (auth[0] !== "mx.google.com" || !auth.some(part => /^dkim=pass\s/.test(part) &&
      part.split(/\s+/).includes(`header.i=@${domain}`))) return;
  const account = header(payload, "to").trim().toLowerCase();
  const originalId = /^<([\w-]+)@archipelago\.local>$/.exec(header(payload, "in-reply-to").trim())?.[1];
  if (!originalId || !emailAddress(account)) return;
  const reports = payload.parts.map(object).filter(part => part.mimeType === "message/delivery-status");
  if (reports.length !== 1) return;
  const data = object(reports[0].body ?? {}).data;
  if (typeof data !== "string" || data.length > maxText) return;
  const fields = Buffer.from(data, "base64url").toString("utf8").split(/\r?\n/);
  const field = (name: string) => {
    const values = fields.filter(line => line.toLowerCase().startsWith(`${name}:`));
    return values.length === 1 ? values[0].slice(name.length + 1).trim().toLowerCase() : "";
  };
  const recipient = /^rfc822;\s*(\S+)$/.exec(field("final-recipient"))?.[1];
  if (!emailAddress(recipient) || field("action") !== "failed" || !/^5\.\d+\.\d+$/.test(field("status"))) return;
  return { originalId, account, recipient };
}

function salesMessage(message: Record<string, unknown>): SalesMessage {
  const receivedAt = typeof message.internalDate === "string" && /^\d+$/.test(message.internalDate)
    ? Number(message.internalDate) : NaN;
  if (!gmailId(message.id) || !Number.isSafeInteger(receivedAt)) throw new Error("Invalid Gmail sales message.");
  const payload = object(message.payload);
  const text = plainText(payload, maxText);
  const snippet = typeof message.snippet === "string" ? message.snippet.slice(0, 1000).trim() : "";
  const from = fromAddress(payload);
  const subject = header(payload, "subject");
  const automatic = header(payload, "auto-submitted").toLowerCase();
  const notice = mailNotice(from, subject, !!automatic && automatic !== "no");
  return {
    id: message.id, from, subject, notice, gmailFailure: notice === "bounce" ? deliveryFailure(payload, from) : undefined,
    text: text || (snippet ? `${snippet}\n[Preview only. Review the complete message in Gmail.]` : ""), receivedAt,
  };
}

export async function readSalesThread(threadId: string, account: string): Promise<SalesMessage[]> {
  const url = threadUrl(threadId);
  const saved = await access();
  if (saved.email !== account) throw new Error("Use the original mailbox to check replies.");
  const data = await requestSalesJson(saved, url, { headers: { Authorization: `Bearer ${saved.accessToken}` } }, 4_000_000);
  const messages = threadMessages(data, threadId).map(salesMessage);
  gmailEvidence(saved).record("verified");
  return messages;
}

type SentMail = Pick<OutgoingMail, "to" | "subject" | "body" | "messageId">;

async function confirmMail(input: SentMail & { threadId?: string | null }, saved: Session) {
  if (!emailAddress(input.to)) throw new Error("Invalid sales recipient.");
  const id = messageId(input.messageId);
  const headers = { Authorization: `Bearer ${saved.accessToken}` };
  const query = new URLSearchParams({ q: `in:sent rfc822msgid:${id.slice(1, -1)}`, maxResults: "2" });
  const result = await requestSalesJson(saved, `${gmail}/messages?${query}`, { headers });
  if (!Array.isArray(result.messages) || result.messages.length !== 1 || result.nextPageToken) return null;
  const candidate = object(result.messages[0]);
  if (!gmailId(candidate.id)) return null;
  const response = await requestSalesJson(saved, `${gmail}/messages/${candidate.id}?format=full`, { headers }, 1_000_000);
  if (!gmailId(response.id) || !gmailId(response.threadId) || response.id !== candidate.id ||
      !Array.isArray(response.labelIds) || !response.labelIds.includes("SENT") ||
      input.threadId && response.threadId !== input.threadId ||
      candidate.threadId !== undefined && candidate.threadId !== response.threadId) return null;
  const payload = object(response.payload);
  if (payload.mimeType !== "text/plain" || header(payload, "cc") || header(payload, "bcc")) return null;
  const normalize = (value: string) => value.replace(/\r\n|\r/g, "\n");
  if (header(payload, "message-id") !== id || header(payload, "to").toLowerCase() !== input.to.toLowerCase() ||
      fromAddress(payload).toLowerCase() !== saved.email.toLowerCase() ||
      header(payload, "subject") !== input.subject ||
      normalize(plainText(payload, maxOutgoingText)) !== normalize(input.body)) return null;
  gmailEvidence(saved).record("verified", "Mail request");
  return { id: response.id, threadId: response.threadId };
}

export async function confirmSentMail(input: SentMail & { sender?: string; threadId?: string }) {
  if (!emailAddress(input.to)) throw new Error("Invalid sales recipient.");
  const saved = await access();
  if (input.sender && saved.email.toLowerCase() !== input.sender) throw new Error("Use the original mailbox.");
  return confirmMail(input, saved);
}

export async function confirmOrdinaryMail(input: SentMail & { mailbox: string; threadId: string | null }) {
  return confirmMail(input, await ordinaryAccess(input.mailbox));
}
