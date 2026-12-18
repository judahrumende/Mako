import { billingDigest } from "../state/billing-identity.js";
import { randomUUID } from "node:crypto";
import { onlineFetch } from "../state/connectivity.js";
import { MandateError } from "../operating-mandate.js";
import { accessRejected, connectionEvidence } from "../connection-evidence.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { privateRead, privateWrite } from "../inference/chatgpt-session.js";
import { requireHostServiceIdentity } from "../host-service-identities.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const origin = "https://backend.composio.dev";
const storage = "business-mcp.json";
const timeout = 15_000;
const toolkits = {
  tavily: ["TAVILY_SEARCH"],
  agent_mail: [
    "AGENT_MAIL_CREATE_INBOX", "AGENT_MAIL_EXTEND_INBOX", "AGENT_MAIL_LIST_POD_INBOXES",
    "AGENT_MAIL_LIST_MESSAGES", "AGENT_MAIL_GET_THREAD", "AGENT_MAIL_GET_MESSAGE",
    "AGENT_MAIL_SEND_MESSAGE", "AGENT_MAIL_REPLY_TO_MESSAGE",
  ],
} as const;
export type BusinessMcpTool = (typeof toolkits)[keyof typeof toolkits][number];
const allowedTools: readonly BusinessMcpTool[] = [...toolkits.tavily, ...toolkits.agent_mail];

interface Connection {
  key: string;
  url: string;
  userId: string;
  sessionId?: string;
  billingAccount?: string;
}

function project(saved: Connection) {
  return saved.billingAccount ?? billingDigest("composio", saved.key, saved.userId);
}

export type Execution = { account?: string; logId: string; sessionId: string; started: number; finished: number };
export type ReadBilling = { chargeMills: number | null; execution: Execution | null; account: string; started: number; reference: string };

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value) ? value : undefined;
}

type Tool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

const expectedInputs = {
  TAVILY_SEARCH: { required: ["query"], fields: { query: "string", max_results: "integer", search_depth: "string", include_answer: "boolean", include_raw_content: "boolean", include_images: "boolean" } },
  AGENT_MAIL_CREATE_INBOX: { required: [], fields: { months: "integer", username: "string", display_name: "string" } },
  AGENT_MAIL_EXTEND_INBOX: { required: ["inbox_id", "months"], fields: { inbox_id: "string", months: "integer" } },
  AGENT_MAIL_LIST_POD_INBOXES: { required: [], fields: { limit: "integer", page_token: "string" } },
  AGENT_MAIL_LIST_MESSAGES: { required: ["inbox_id"], fields: { inbox_id: "string", limit: "integer", page_token: "string", labels: "array", ascending: "boolean", after: "string", before: "string" } },
  AGENT_MAIL_GET_THREAD: { required: ["inbox_id", "thread_id"], fields: { inbox_id: "string", thread_id: "string", limit: "integer" } },
  AGENT_MAIL_GET_MESSAGE: { required: ["inbox_id", "message_id"], fields: { inbox_id: "string", message_id: "string" } },
  AGENT_MAIL_SEND_MESSAGE: { required: ["inbox_id"], fields: { inbox_id: "string", to: "array", subject: "string", text: "string", labels: "array", headers: "object" } },
  AGENT_MAIL_REPLY_TO_MESSAGE: { required: ["inbox_id", "message_id"], fields: { inbox_id: "string", message_id: "string", to: "string", text: "string", labels: "array", headers: "object", reply_all: "boolean" } },
} satisfies Record<BusinessMcpTool, { required: string[]; fields: Record<string, string> }>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trustedUrl(value: unknown): URL {
  if (typeof value !== "string") throw new Error("Invalid business MCP destination.");
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password || url.hash) {
    throw new Error("Invalid business MCP destination.");
  }
  return url;
}

function validKey(value: unknown): value is string {
  return typeof value === "string" && /^[!-~]{1,1024}$/.test(value);
}

function connection(): Connection | undefined {
  const raw = privateRead(storage);
  if (!raw) return undefined;
  const value: unknown = JSON.parse(raw);
  if (!record(value) || !validKey(value.key) || typeof value.userId !== "string" || !value.userId) {
    throw new Error("Invalid business MCP connection.");
  }
  const billingAccount = value.billingAccount;
  if (billingAccount !== undefined && (typeof billingAccount !== "string" || !/^[a-f0-9]{64}$/.test(billingAccount))) throw new Error("Invalid business account.");
  return { billingAccount, key: value.key, userId: value.userId, url: trustedUrl(value.url).href, sessionId: identifier(value.sessionId) };
}

// A transfer carries the provider user identity and billing scope, excluding
// the project key and session URL. The owner supplies the original key again.
export function exportBusinessMcpHostIdentity() {
  const saved = connection();
  return saved ? { userId: saved.userId, billingAccount: project(saved) } : null;
}
function parseHostIdentity(value: unknown) {
  if (!record(value) || typeof value.userId !== "string" || !/^archipelago_[a-f0-9-]{36}$/.test(value.userId) ||
      typeof value.billingAccount !== "string" || !/^[a-f0-9]{64}$/.test(value.billingAccount)) {
    throw new Error("Invalid transferred Business tools identity.");
  }
  return { userId: value.userId, billingAccount: value.billingAccount };
}
export function restoreBusinessMcpHostIdentity(value: unknown, directory: string) {
  if (value === null) return;
  const identity = parseHostIdentity(value);
  writeFileSync(join(directory, "business-host-identity.json"), JSON.stringify(identity), { flag: "wx", mode: 0o600, flush: true });
}

export function businessMcpConnected(): boolean {
  try {
    return connection() !== undefined;
  } catch {
    return false;
  }
}

export function businessEvidence(inboxId?: string, saved = connection()) {
  if (!saved) return;
  const identity = [saved.key, saved.userId, saved.url];
  return inboxId ? connectionEvidence("agentmail", ...identity, inboxId) : connectionEvidence("tavily", ...identity);
}

function projectFailure(saved: Connection, inboxId: string | undefined, rejected: boolean) {
  const state = rejected ? "rejected" : "unavailable";
  businessEvidence(undefined, saved)?.record(state, "Business tools");
  if (inboxId) businessEvidence(inboxId, saved)?.record(state, "Business tools");
}

async function trustedFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const destination = trustedUrl(String(url));
  const deadline = AbortSignal.timeout(timeout);
  const response = await onlineFetch(destination, {
    ...init,
    redirect: "error",
    signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
  });
  if (response.redirected || (response.status >= 300 && response.status < 400)) {
    throw new Error("Business MCP redirects are prohibited.");
  }
  return response;
}

function supportsType(schema: unknown, type: string): boolean {
  if (!record(schema)) return false;
  if (schema.type === type || (Array.isArray(schema.type) && schema.type.includes(type))) return true;
  return [schema.anyOf, schema.oneOf].some(
    choices => Array.isArray(choices) && choices.some(choice => supportsType(choice, type)),
  );
}

function isAllowed(name: string): name is BusinessMcpTool {
  return allowedTools.some(tool => tool === name);
}

async function verifiedTools(client: Client): Promise<Map<BusinessMcpTool, Tool>> {
  const tools = new Map<BusinessMcpTool, Tool>();
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { timeout });
    for (const tool of page.tools) {
      if (!isAllowed(tool.name) || tools.has(tool.name)) throw new Error("Unexpected business MCP tool.");
      const expected = expectedInputs[tool.name];
      const properties = tool.inputSchema.properties ?? {};
      const required = tool.inputSchema.required ?? [];
      if (required.some(field => !expected.required.some(name => name === field)) ||
          expected.required.some(field => !required.includes(field)) ||
          Object.entries(expected.fields).some(([field, type]) => !supportsType(properties[field], type))) {
        throw new Error("Incompatible business MCP tool schema.");
      }
      tools.set(tool.name, tool);
    }
    cursor = page.nextCursor;
    if (cursor && (page.tools.length === 0 || tools.size === allowedTools.length)) {
      throw new Error("Unexpected business MCP tool page.");
    }
  } while (cursor);
  if (tools.size !== allowedTools.length) throw new Error("Missing business MCP tool.");
  return tools;
}

async function withSession<T>(
  saved: Connection,
  run: (client: Client, tools: Map<BusinessMcpTool, Tool>) => Promise<T>,
  onRejected: () => void,
): Promise<T> {
  const client = new Client({ name: "Archipelago", version: "1.0.0" });
  const deadline = AbortSignal.timeout(timeout);
  const transport = new StreamableHTTPClientTransport(trustedUrl(saved.url), {
    requestInit: { headers: { "x-api-key": saved.key }, redirect: "error" },
    fetch: async (url, init) => {
      const response = await trustedFetch(url, {
        ...init, signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
      });
      if (accessRejected(response.status)) onRejected();
      return response;
    },
    reconnectionOptions: {
      maxRetries: 0, initialReconnectionDelay: 1_000, maxReconnectionDelay: 1_000, reconnectionDelayGrowFactor: 1,
    },
  });
  try {
    await client.connect(transport, { timeout });
    return await run(client, await verifiedTools(client));
  } finally {
    await client.close();
  }
}

export async function connectBusinessMcp(key: string, verification?: {
  expectedInbox: { id: string } | { name: string };
  beforeDispatch: (reference: string, started: number) => void;
  accountRead: (billing: ReadBilling) => void;
}): Promise<void> {
  let previous: Connection | undefined;
  let rejected = false;
  try {
    if (!validKey(key)) throw new Error("Invalid business MCP credential.");
    previous = connection();
    const rawIdentity = privateRead("business-host-identity.json");
    const transferred = rawIdentity ? parseHostIdentity(JSON.parse(rawIdentity)) : undefined;
    if (transferred) requireHostServiceIdentity("business", key);
    const userId = previous?.userId ?? transferred?.userId ?? `archipelago_${randomUUID()}`;
    const filters = {
      tavily: { enable: toolkits.tavily },
      agent_mail: { enable: toolkits.agent_mail },
    };
    const response = await trustedFetch(`${origin}/api/v3.1/tool_router/session`, {
      method: "POST",
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        user_id: userId,
        toolkits: { enable: Object.keys(toolkits) },
        tools: filters,
        manage_connections: { enable: false },
        workbench: { enable: false },
        proxy_execute: { enable: false },
        multi_account: { enable: false },
        preload: { tools: "all" },
        search: { enable: false },
        execute: { enable_multi_execute: false },
        instant: {
          toolkits: { enable: Object.keys(toolkits) },
          tools: filters,
          return_instant_charge: true,
        },
      }),
    });
    if (!response.ok) {
      rejected = accessRejected(response.status);
      throw new Error("Business MCP session creation failed.");
    }
    const result: unknown = await response.json();
    if (!record(result) || !record(result.mcp)) throw new Error("Invalid business MCP session.");
    const saved: Connection = { key, userId, url: trustedUrl(result.mcp.url).href, sessionId: identifier(result.session_id),
      billingAccount: transferred?.billingAccount ?? (previous && (previous.key === key || verification) ? project(previous) : undefined) };
    await withSession(saved, async client => {
      if (verification && previous?.key !== key) {
        const started = Date.now(), reference = randomUUID();
        verification.beforeDispatch(reference, started);
        const response = await client.callTool({ name: "AGENT_MAIL_LIST_POD_INBOXES", arguments: { limit: 100 } }, undefined, { timeout });
        const { data, chargeMills, execution } = providerData(response, saved, started);
        const { expectedInbox } = verification;
        const ownsInbox = record(data) && Array.isArray(data.inboxes) &&
          data.inboxes.some(inbox => record(inbox) && typeof inbox.inbox_id === "string" &&
            ("id" in expectedInbox ? inbox.inbox_id === expectedInbox.id
              : inbox.inbox_id.startsWith(`${expectedInbox.name}@composio.agentmail.to.`)));
        const account = ownsInbox ? project(saved) : project({ ...saved, billingAccount: undefined });
        verification.accountRead({ chargeMills, execution: ownsInbox ? execution : null, account, started, reference });
        if (!ownsInbox) {
          throw new Error("The project does not own the recorded business inbox.");
        }
        if (transferred && "id" in expectedInbox) businessEvidence(expectedInbox.id, saved)?.record("verified", "Mailbox access");
      }
    }, () => { rejected = true; });
    privateWrite(storage, JSON.stringify(saved));
  } catch (error) {
    if (error instanceof MandateError) throw error;
    const expected = verification?.expectedInbox;
    if (previous?.key === key) projectFailure(previous, expected && ("id" in expected ? expected.id : expected.name), rejected);
    throw new Error("Could not verify the business tools connection. Check the Composio project key and Instant Tools settings.");
  }
}

function decoded(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function providerData(result: Awaited<ReturnType<Client["callTool"]>>, saved: Connection, started: number) {
  if (result.isError) throw new Error("Business MCP reported an error.");
  const content = Array.isArray(result.content) ? result.content : [];
  const first: unknown = content[0];
  const envelope: unknown = result.structuredContent ??
    (content.length === 1 && record(first) && first.type === "text" && typeof first.text === "string"
      ? decoded(first.text) : undefined);
  if (!record(envelope) || envelope.successful !== true ||
      (envelope.error !== undefined && envelope.error !== null && envelope.error !== "")) {
    throw new Error("Business MCP success was not confirmed.");
  }
  const body = decoded(envelope.data);
  const data = record(body) && Object.hasOwn(body, "response_data") ? decoded(body.response_data) : body;
  if (!record(data) && !Array.isArray(data)) throw new Error("Invalid business MCP result.");
  const serialized = JSON.stringify(data);
  if ([saved.key, saved.url].some(secret => serialized.includes(JSON.stringify(secret).slice(1, -1)))) {
    throw new Error("Business MCP returned private connection information.");
  }
  const charge = envelope.instant_charge ?? (record(body) ? body.instant_charge : undefined);
  if (charge != null && (!record(charge) || charge.currency !== "USD")) throw new Error("Invalid reported tool charge.");
  const logId = identifier(envelope.log_id);
  const execution = logId && saved.sessionId ? { account: project(saved), logId, sessionId: saved.sessionId, started, finished: Date.now() } : null;
  return { data, chargeMills: charge == null ? null : usdMills(charge.amount), execution };
}

function usdMills(amount: unknown) {
  if (typeof amount !== "string" || !/^\d{1,6}(?:\.\d{1,12})?$/.test(amount)) throw new Error("Invalid reported tool charge.");
  const [whole, fraction = ""] = amount.split(".");
  return Number(whole) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3)) + Number(/[1-9]/.test(fraction.slice(3)));
}

async function inboxExecutionLog(saved: Connection, execution: Execution) {
  if (!identifier(execution.logId)) throw new Error("Missing business tool log.");
  const response = await trustedFetch(`${origin}/api/v3.1/logs/tool_execution/${execution.logId}`, {
    headers: { "x-api-key": saved.key }, cache: "no-store",
  });
  if (!response.ok) throw new Error("Business tool log unavailable.");
  const log: unknown = await response.json();
  if (!record(log) || log.id !== execution.logId || log.type !== "tool.execution" || log.status !== "success" ||
      !record(log.metadata) || log.metadata.session_id !== execution.sessionId ||
      log.metadata.credential_source !== "instant_account" || typeof log.timestamp !== "string" ||
      !(Date.parse(log.timestamp) >= execution.started && Date.parse(log.timestamp) <= execution.finished) ||
      (log.user_id !== undefined && log.user_id !== saved.userId) ||
      (record(log.context) && log.context.session_id !== undefined && log.context.session_id !== execution.sessionId) ||
      (record(log.context) && log.context.user_id !== undefined && log.context.user_id !== saved.userId) ||
      (log.metadata.user_id !== undefined && log.metadata.user_id !== saved.userId)) {
    throw new Error("Business tool log does not match the inbox request.");
  }
  return log.metadata;
}

export async function inboxExecutionCharge(execution: Execution) {
  const saved = connection();
  if (!saved) throw new Error("Missing business tool connection.");
  if (execution.account && execution.account !== project(saved)) throw new Error("Reconnect the original business account.");
  const metadata = await inboxExecutionLog(saved, execution);
  if (metadata.currency !== undefined && metadata.currency !== "USD") throw new Error("Invalid reported tool charge currency.");
  return usdMills(metadata.instant_charge);
}

export function currentBusinessExecution<T extends Execution>(outstanding: T[]) {
  const sessionId = connection()?.sessionId;
  return outstanding.find(entry => entry.sessionId === sessionId);
}

export async function recoverBusinessKey(key: string, execution: Execution, authorize: () => void) {
  const saved = connection();
  if (!saved || execution.sessionId !== saved.sessionId || !validKey(key)) throw new Error("Cannot verify the original business tools session.");
  const replacement = { ...saved, key, billingAccount: project(saved) };
  authorize();
  try {
    await inboxExecutionLog(replacement, execution);
  } catch {
    throw new Error("Could not verify the original inbox log. Check the Composio project key.");
  }
  authorize();
  privateWrite(storage, JSON.stringify(replacement));
}

export async function businessMcpCall(tool: BusinessMcpTool, args: Record<string, unknown>,
  beforeDispatch: (account: string, reference: string, started: number) => void | Promise<void>, inboxId?: string) {
  if (!isAllowed(tool)) throw new Error("Business MCP tool not allowed.");
  let saved: Connection | undefined;
  let rejected = false;
  try {
    const current = connection();
    if (!current) throw new Error("Business tools are not connected.");
    saved = current;
    return await withSession(current, async (client, tools) => {
      const selected = tools.get(tool);
      if (!selected ||
          Object.keys(args).some(key => !Object.hasOwn(selected.inputSchema.properties ?? {}, key)) ||
          (selected.inputSchema.required ?? []).some(key => !Object.hasOwn(args, key))) {
        throw new Error("Invalid business MCP arguments.");
      }
      const started = Date.now(), reference = randomUUID();
      await beforeDispatch(project(current), reference, started);
      const result = await client.callTool({ name: tool, arguments: args }, undefined, { timeout });
      return { ...providerData(result, current, started), account: project(current), started, reference };
    }, () => { rejected = true; });
  } catch (error) {
    if (error instanceof MandateError) throw error;
    if (saved && rejected) projectFailure(saved, inboxId, true);
    else if (saved && tool === "TAVILY_SEARCH") businessEvidence(undefined, saved)?.record("unavailable");
    else if (saved && inboxId) businessEvidence(inboxId, saved)?.record("unavailable", "Mail request");
    throw new Error("Business tool result could not be confirmed. Reconcile the previous action before trying again.");
  }
}
