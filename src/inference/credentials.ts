import fs from "node:fs";
import { requireOnline } from "../state/connectivity.js";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { withFleetLock, withWorkerLock } from "../dispatch-lock.js";
import { agentDirectory, fleetDirectory, loadAgent, readProviderCredential, stateFile, type ProviderId } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { createOpenRouter, OPENROUTER_MODEL } from "./openrouter.js";
import { InferenceStop } from "./client.js";
import { openRouterKeySource, readOpenRouterKey } from "../agent/provider.js";
import { chatGptStatus } from "./chatgpt-session.js";
import { openAiStatus } from "./openai-session.js";
import { approvedModelSpending } from "./approved-model-spending.js";
import { requireDispatch } from "../operating-mandate.js";

export function configuredCredential(directory: string, provider: ProviderId) {
  if (provider !== "openrouter") throw new Error("ChatGPT uses account sign-in.");
  const config = loadAgent(directory);
  if (config.providerMode !== provider) throw new Error("Provider is not configured for this agent.");
  return { config, keySource: openRouterKeySource(config) };
}

export function managedRouterKeyStatus(directory: string): "present" | "missing" | "unavailable" {
  try {
    readProviderCredential(directory, "openrouter");
    return "present";
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? "missing" : "unavailable";
  }
}

export function credentialStatus(directory: string, provider: ProviderId) {
  if (provider === "chatgpt") return { source: "managed" as const, configured: chatGptStatus().connected };
  if (provider === "openai") return { source: "managed" as const, configured: openAiStatus().connected };
  const { keySource } = configuredCredential(directory, provider);
  if (keySource.kind === "environment") return { source: "external" as const, configured: Boolean(keySource.value) };
  if (keySource.kind === "external-file") return { source: "external" as const, configured: true };
  return { source: "managed" as const, configured: managedRouterKeyStatus(directory) === "present" };
}

export function keyForTest(directory: string, provider: ProviderId, candidate: string): string {
  const { config } = configuredCredential(directory, provider);
  const key = candidate.trim() || readOpenRouterKey(config, directory);
  if (!key || !/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error("Invalid provider key.");
  return key;
}

const connectionCheckKey = "dashboard_openrouter_connection_check";

function credentialFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function connectionCheckedAt(db: Database.Database, directory: string, config: ReturnType<typeof loadAgent>): number | null {
  if (approvedModelSpending(config).preferred === "chatgpt") return chatGptStatus().checkedAt;
  const record = db.prepare<[string], string>("SELECT value FROM kv WHERE key = ?").pluck().get(connectionCheckKey);
  const match = record && /^(\d{13}):([a-f0-9]{64})$/.exec(record);
  if (!match) return null;
  try {
    const current = readOpenRouterKey(config, directory);
    return current && credentialFingerprint(current) === match[2] ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export function recordConnectionCheck(directory: string, provider: ProviderId, checkedKey: string): number | null {
  const { config } = configuredCredential(directory, provider);
  try {
    if (readOpenRouterKey(config, directory) !== checkedKey) return null;
  } catch {
    return null;
  }
  const at = Date.now();
  const db = createDatabase(stateFile(directory));
  try {
    db.raw.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)")
      .run(connectionCheckKey, `${at}:${credentialFingerprint(checkedKey)}`);
    return at;
  } finally {
    db.close();
  }
}

export async function checkCredential(key: string, transport = fetch) {
  requireOnline();
  if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error("Invalid OpenRouter key.");
  const response = await transport("https://openrouter.ai/api/v1/key", {
    headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), redirect: "error",
  }).catch(() => { throw new Error("Could not reach OpenRouter."); });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenRouter key check returned HTTP ${response.status}.`);
  }
  const data: unknown = await response.json().catch(() => null);
  const payload = data && typeof data === "object" && "data" in data ? data.data : null;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("OpenRouter key response was invalid.");
  const keyInfo = "limit" in payload ? payload.limit : null;
  if (("is_management_key" in payload && payload.is_management_key === true) ||
      typeof keyInfo !== "number" || !Number.isFinite(keyInfo) || keyInfo <= 0) {
    throw new Error("Use a capped, non-management OpenRouter key.");
  }
  return { model: OPENROUTER_MODEL, capNanos: Math.round(keyInfo * 1_000_000_000) };
}

function checkKeyAssignment(id: string, key: string, assign: boolean): void {
  const db = new Database(path.join(fleetDirectory(), "key-assignments.db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS assigned_keys (agent TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE)");
    const fingerprint = credentialFingerprint(key);
    db.transaction(() => {
      if (db.prepare("SELECT 1 FROM assigned_keys WHERE fingerprint = ? AND agent <> ?").get(fingerprint, id)) {
        throw new Error("This provider key is assigned to another agent.");
      }
      if (assign) db.prepare(`INSERT INTO assigned_keys VALUES (?, ?)
        ON CONFLICT(agent) DO UPDATE SET fingerprint = excluded.fingerprint`).run(id, fingerprint);
    }).immediate();
  } finally {
    db.close();
  }
}

function withKeyLock<T>(key: string, action: () => Promise<T>) {
  return withFleetLock(path.join(fleetDirectory(), "provider-keys"), `provider-key-${credentialFingerprint(key)}`, action);
}

export function withProviderKeyAssignment<T>(id: string, key: string, action: (assign: () => void) => Promise<T>): Promise<T | undefined> {
  return withKeyLock(key, () => action(() => {
    try {
      checkKeyAssignment(id, key, true);
    } catch {
      throw new InferenceStop("auth", "Provider key could not be assigned to this agent.");
    }
  }));
}

export async function replaceCredential(id: string, provider: ProviderId, candidate: string, transport = fetch) {
  const directory = agentDirectory(id);
  const key = candidate.trim();
  if (configuredCredential(directory, provider).keySource.kind !== "managed") {
    throw new Error("Replace this externally managed key in its current source.");
  }
  const result = await checkCredential(key, transport);
  const saved = await withWorkerLock(directory, () => withKeyLock(key, async () => {
    const { keySource, config } = configuredCredential(directory, provider);
    if (keySource.kind !== "managed") throw new Error("This key is externally managed.");
    if (result.capNanos > config.lifetimeLimitNanos) {
      throw new Error("The key cap exceeds this agent's lifetime limit.");
    }
    checkKeyAssignment(id, key, false);
    const root = path.join(directory, "credentials");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const info = fs.lstatSync(root);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
      throw new Error("Provider credentials directory is not private.");
    }
    const temporary = path.join(root, `.key-${randomUUID()}`);
    try {
      fs.writeFileSync(temporary, key, { mode: 0o600, flag: "wx", flush: true });
      fs.renameSync(temporary, path.join(root, `${provider}.key`));
      checkKeyAssignment(id, key, true);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    return result;
  }));
  if (!saved) throw new Error("This agent or key is in use. Try again after the current operation completes.");
  return saved;
}

export async function probeModel(id: string, provider: ProviderId, key: string) {
  if (process.env.ARCHIPELAGO_ALLOW_PAID !== "1") throw new Error("Enable paid inference before running a model test.");
  const directory = agentDirectory(id);
  configuredCredential(directory, provider);
  const result = await withWorkerLock(directory, () => withKeyLock(key, async () => {
    const { config } = configuredCredential(directory, provider);
    const db = createDatabase(stateFile(directory));
    try {
      checkKeyAssignment(id, key, false);
      requireDispatch(id);
      const inference = createOpenRouter({ db: db.raw, ...config, apiKey: key, verifyCap: true, beforeDispatch: () => requireDispatch(id) });
      const response = await inference.chat([{ role: "user", content: "Reply OK." }],
        { purpose: "credential_probe", maxTokens: 32 });
      return { model: response.model, usage: response.usage };
    } finally {
      db.close();
    }
  }));
  if (!result) throw new Error("This agent or key is in use. Try again after the current operation completes.");
  return result;
}
