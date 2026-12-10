import Database from "better-sqlite3";
import path from "node:path";
import { openWorkspace } from "../agent/workspace.js";
import { LearnedSkills } from "../agent/learned-skills.js";
import { agentDirectory, loadAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { checkCredential, keyForTest, probeModel, recordConnectionCheck, replaceCredential } from "../inference/credentials.js";
import { reconcileUsage } from "../inference/openrouter.js";

export function browseWorkspace(id: string, name: string, preview: boolean) {
  const directory = agentDirectory(id);
  loadAgent(directory);
  const workspace = openWorkspace(path.join(directory, "workspace"));
  return preview ? { text: workspace.read(name) } : { entries: workspace.entries(name) };
}

export function officeSaveStatus(agentId: string, action: string, target: string, expected: string) {
  const directory = agentDirectory(agentId);
  loadAgent(directory);
  const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    const jobs = new JobStore(db, false);
    if (action === "review") {
      const state = jobs.get(target)?.state;
      return state === expected ? "saved" : state === "needs_review" ? "pending" : "unknown";
    }
    const saved = db.prepare("SELECT cost_nanos FROM usage_reconciliations WHERE attempt_id = ?").pluck().get(target);
    if (saved !== undefined) return saved === Number(expected) ? "saved" : "unknown";
    return db.prepare(`SELECT 1 FROM provider_usage WHERE attempt_id = ?
      AND (status IN ('pending', 'unresolved') OR (status = 'actual' AND cost_nanos IS NULL))`).get(target)
      ? "pending" : "unknown";
  } finally {
    db.close();
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected JSON fields.");
  return value as Record<string, unknown>;
}

export async function agentOperation(id: string, action: string, payload: unknown) {
  const directory = agentDirectory(id);
  const config = loadAgent(directory);
  const data = object(payload);
  if (action === "test-key" || action === "replace-key" || action === "test-model") {
    const provider = config.providerChain.find(provider => provider === data.provider);
    if (!provider || typeof data.key !== "string" || data.key.length > 4096) throw new Error("Invalid provider or key.");
    if (action === "replace-key") return replaceCredential(id, provider, data.key);
    const key = keyForTest(directory, provider, data.key);
    if (action === "test-model") return probeModel(id, provider, key);
    const result = await checkCredential(key);
    if (data.key.trim()) return result;
    if (result.capNanos > config.lifetimeLimitNanos) throw new Error("The key cap exceeds this agent's lifetime limit.");
    return { ...result, checkedAt: recordConnectionCheck(directory, provider, key) };
  }

  const db = createDatabase(stateFile(directory));
  try {
    const jobs = new JobStore(db.raw);
    if (action === "pause") jobs.pause("Paused by operator.");
    else if (action === "resume") {
      if (jobs.reviews().length) throw new Error("Resolve pending job reviews before resuming.");
      jobs.resume();
    } else if (action === "review" && typeof data.jobId === "string" && (data.state === "succeeded" || data.state === "failed")) {
      jobs.review(data.jobId, data.state);
    } else if (action === "reconcile" && typeof data.attemptId === "string" && typeof data.costNanos === "number") {
      reconcileUsage(db.raw, data.attemptId, data.costNanos);
    } else if (action === "skill" && typeof data.task === "string" && (data.version === null ||
        typeof data.version === "number" && Number.isSafeInteger(data.version) && data.version > 0)) {
      new LearnedSkills(db.raw).select(data.task, data.version);
    } else {
      throw new Error("Invalid agent action.");
    }
    return { ok: true };
  } finally {
    db.close();
  }
}
