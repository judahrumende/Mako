import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent } from "../local-config.js";
import { agentIds } from "../fleet-paths.js";
import { agentSummaryIndex } from "../state/agent-summary.js";
import { availableHistory, type FinanceHistory } from "../finance-history.js";
import { forecastMilestones, milestones, type RevenueTargets } from "../revenue-milestones.js";
import { ambitiousRevenueGap } from "../ambitious-revenue-gap.js";

const [week, month, halfYear, year] = milestones;
const defaults: RevenueTargets = {
  week: week.targetAud, month: month.targetAud, halfYear: halfYear.targetAud, year: year.targetAud,
};

function parseTargets(value: unknown): RevenueTargets {
  if (!value || typeof value !== "object") throw new Error("Enter all four revenue targets.");
  const targets = { ...defaults };
  let previous = 0;
  for (const { id } of milestones) {
    const target = Object.getOwnPropertyDescriptor(value, id)?.value;
    if (typeof target !== "number" || !Number.isSafeInteger(target) || target <= 0 || target > 1_000_000_000) {
      throw new Error("Enter whole dollar amounts between $1 and $1 billion.");
    }
    if (target < previous) throw new Error("Each target must be at least as high as the previous one.");
    targets[id] = target;
    previous = target;
  }
  return targets;
}

function openSettings() {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "revenue-goals.db");
  fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  const db = new Database(file);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function saveRevenueTargets(input: unknown): void {
  const targets = parseTargets(input);
  const db = openSettings();
  try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('targetsAud', ?)").run(JSON.stringify(targets));
  } finally {
    db.close();
  }
}

function readSettings(firstAgentAt: number | null, readOnly: boolean) {
  const file = path.join(fleetDirectory(), "revenue-goals.db");
  if ((readOnly || firstAgentAt === null) && !fs.existsSync(file)) {
    return { startedAt: firstAgentAt, targets: defaults };
  }
  if (readOnly && !fs.lstatSync(file).isFile()) throw new Error("Invalid revenue settings file.");
  const db = readOnly ? new Database(file, { readonly: true, fileMustExist: true, timeout: 100 }) : openSettings();
  try {
    if (!readOnly && firstAgentAt !== null) {
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('startedAt', ?)").run(String(firstAgentAt));
    }
    const read = db.prepare<[string], { value: string }>("SELECT value FROM settings WHERE key = ?");
    const start = read.get("startedAt");
    const targets = read.get("targetsAud");
    return { startedAt: start ? Number(start.value) : firstAgentAt, targets: targets ? parseTargets(JSON.parse(targets.value)) : defaults };
  } finally {
    db.close();
  }
}

const creationDates = agentSummaryIndex(id => ({
  value: loadAgent(agentDirectory(id)).createdAt, expiresAt: Infinity,
}), "profile");

export function getRevenueMilestones(now = Date.now(), { readOnly = false, ledger = availableHistory(now) }: {
  readOnly?: boolean; ledger?: FinanceHistory | null;
} = {}) {
  let firstAgentAt: number | null = null;
  let historyComplete = ledger !== null && (ledger.snapshot?.paymentEvidenceAvailable ?? true);
  const sales = new Map<string, { agent: string; settledAt: number; amountCents: bigint }>();
  try {
    for (const event of ledger?.ordered ?? []) {
      if (event.type !== "payment" && event.type !== "reversal") continue;
      if (!event.reference || !event.agentId) continue;
      const sale = sales.get(event.reference) ?? { agent: event.agentId, settledAt: 0, amountCents: 0n };
      if (event.type === "payment") sale.settledAt = event.receivedAt ?? event.at;
      sale.amountCents += BigInt(event.amountCents);
      sales.set(event.reference, sale);
    }
  } catch {
    historyComplete = false;
  }
  const ids = agentIds();
  const creationDate = creationDates(ids, now);
  const agents = ids.map(id => {
    const collected: { settledAt: number; amountCents: bigint }[] = [];
    try {
      const createdAt = creationDate(id) ?? Math.floor(fs.statSync(agentDirectory(id)).birthtimeMs);
      if (createdAt > 0 && createdAt <= now) firstAgentAt = Math.min(firstAgentAt ?? createdAt, createdAt);
      else historyComplete = false;
      for (const sale of sales.values()) {
        if (sale.agent !== id || sale.settledAt > now || sale.amountCents <= 0n) continue;
        collected.push({ settledAt: Math.max(createdAt, sale.settledAt), amountCents: sale.amountCents });
      }
    } catch {
      historyComplete = false;
    }
    return { id, collected };
  });
  const { startedAt, targets } = readSettings(firstAgentAt, readOnly);
  const receipts = agents.flatMap(agent => agent.collected)
    .filter(receipt => startedAt !== null && receipt.settledAt >= startedAt)
    .sort((a, b) => a.settledAt - b.settledAt);
  return {
    startedAt, targets, historyComplete,
    milestones: forecastMilestones({ startedAt, now, targets, agents, historyComplete }).map(row => {
      if (row.status !== "met") return { ...row, achievedAt: null };
      let remaining = BigInt(row.targetAud) * 100n;
      for (const receipt of receipts) {
        remaining -= receipt.amountCents;
        if (remaining <= 0n) return { ...row, achievedAt: receipt.settledAt };
      }
      return { ...row, achievedAt: null };
    }),
  };
}

export function getRevenueGoals(now = Date.now(), options: Parameters<typeof getRevenueMilestones>[1] = {}) {
  return { ...getRevenueMilestones(now, options), ambition: ambitiousRevenueGap(now) };
}
