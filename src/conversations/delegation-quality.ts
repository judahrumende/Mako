import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readCurrentWorkOutput } from "./delegated-files.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { conversationJobPrefix } from "../state/jobs.js";

type SourceRow = { id: string; amounts: number[]; reportedTotal: number };
type CostTarget = { role: string; workload: string; nanos: number };
type Source = { version: 1; path: string; digest: string; rows: SourceRow[]; costTarget?: CostTarget };

function sourceRows(value: unknown): SourceRow[] {
  if (!Array.isArray(value) || !value.length || value.length > 50) throw new Error("Provide 1 to 50 source rows.");
  const ids = new Set<string>();
  return value.map(row => {
    if (!row || typeof row !== "object" || Object.keys(row).length !== 3 ||
        typeof row.id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(row.id) || ids.has(row.id) ||
        !Array.isArray(row.amounts) || !row.amounts.length || row.amounts.length > 50 ||
        !row.amounts.every((n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && Math.abs(n) <= 1_000_000) ||
        !Number.isSafeInteger(row.reportedTotal)) throw new Error("Invalid source row.");
    ids.add(row.id);
    return { id: row.id, amounts: row.amounts, reportedTotal: row.reportedTotal };
  });
}

export function captureQualitySource(db: Database.Database, scope: FileWorkScope, path: string,
  terms: { role: string; workload: string }): Source {
  const prefix = conversationJobPrefix(scope.agentId);
  if (!scope.jobId.startsWith(prefix)) throw new Error("Quality source requires an originating owner request.");
  const message = db.prepare<[string, string], { text: string }>(
    "SELECT text FROM chief_messages WHERE id=? AND conversationId=? AND sender IS NULL",
  ).get(scope.jobId.slice(prefix.length), scope.conversationId);
  const blocks = [...(message?.text ?? "").matchAll(/```quality-source\r?\n([\s\S]*?)\r?\n```/g)];
  if (blocks.length !== 1) throw new Error("Quality source requires one owner-supplied quality-source block.");
  const ownerRows = sourceRows(JSON.parse(blocks[0][1]));
  const result = readCurrentWorkOutput({ ...scope, path });
  if (result.status !== "read") throw new Error("Quality source must be a verified output of the active Chief job.");
  const rows = sourceRows(JSON.parse(result.bytes.toString("utf8")));
  if (JSON.stringify(rows) !== JSON.stringify(ownerRows)) throw new Error("Quality source differs from the owner-supplied source.");
  const targets = [...(message?.text ?? "").matchAll(/```cost-target\r?\n([\s\S]*?)\r?\n```/g)];
  if (targets.length > 1) throw new Error("Provide at most one owner cost target.");
  let costTarget: CostTarget | undefined;
  if (targets.length) {
    const target = JSON.parse(targets[0][1]);
    if (!target || target.role !== terms.role || target.workload !== terms.workload ||
        !Number.isSafeInteger(target.nanos) || target.nanos <= 0) {
      throw new Error("Cost target must match the assigned role and workload.");
    }
    costTarget = { role: target.role, workload: target.workload, nanos: target.nanos };
  }
  return { version: 1, path, digest: createHash("sha256").update(result.bytes).digest("hex"), rows,
    ...(costTarget ? { costTarget } : {}) };
}

export function storedQualitySource(db: Database.Database, id: string): Source | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='delegation_quality_checks'").get()) return null;
  const row = db.prepare<[string], { checks: string }>("SELECT checks FROM delegation_quality_checks WHERE delegationId=?").get(id);
  if (!row) return null;
  const value = JSON.parse(row.checks);
  // Historical caller-asserted arrays have no verified source.
  if (!value || value.version !== 1 || typeof value.path !== "string" ||
      typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) return null;
  return { ...value, rows: sourceRows(value.rows) };
}

export function qualityInstruction(source: Source) {
  return JSON.stringify(source.rows) +
    '. Return JSON {"corrections":[{"id":"check-id","value":"corrected total as a string"}]} for incorrect reported totals only.';
}

export function verifyQuality(source: Source, output: string | null) {
  const mismatches = new Map<string, { expected: string; reported: string }>(source.rows.map(row => [row.id, {
    expected: String(row.amounts.reduce((sum, amount) => sum + amount, 0)), reported: String(row.reportedTotal),
  }] as const).filter(([, row]) => row.expected !== row.reported));
  let corrections: unknown;
  try { corrections = JSON.parse(output ?? "null")?.corrections; } catch { /* Invalid output fails verification. */ }
  let correct = 0, invalid = 0;
  const seen = new Set<string>();
  if (!Array.isArray(corrections)) invalid++;
  else for (const item of corrections) {
    if (!item || typeof item.id !== "string" || seen.has(item.id) || !mismatches.has(item.id) ||
        item.value !== mismatches.get(item.id)?.expected) { invalid++; continue; }
    seen.add(item.id);
    correct++;
  }
  return { correct, valid: invalid === 0 && correct === mismatches.size,
    quality: mismatches.size ? correct / (mismatches.size + invalid) : invalid ? 0 : 1 };
}
