import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { commercialPilot } from "./commercial-pilot.js";
import { openPilotLedger } from "./commercial-pilot-storage.js";
import { fleetDirectory } from "./fleet-paths.js";

const targets = [
  { id: "week", label: "First 7 days", cents: 100_000 },
  { id: "month", label: "First month", cents: 1_000_000 },
  { id: "halfYear", label: "First 6 months", cents: 10_000_000 },
  { id: "year", label: "First year", cents: 100_000_000 },
] as const;
const dayMs = 86_400_000;

function deadline(startedAt: number, id: (typeof targets)[number]["id"]) {
  if (id === "week") return startedAt + 7 * dayMs;
  const date = new Date(startedAt);
  const day = date.getUTCDate();
  const months = { month: 1, halfYear: 6, year: 12 };
  date.setUTCMonth(date.getUTCMonth() + months[id] + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime();
}

function launchFile() {
  return path.join(fleetDirectory(), "revenue-goals.db");
}

function readLaunch(db: Database.Database) {
  const row = db.prepare<[], { value: string }>("SELECT value FROM settings WHERE key = 'usdLaunchAt'").get();
  if (!row) return null;
  const startedAt = Number(row.value);
  if (!Number.isSafeInteger(startedAt) || startedAt <= 0 || startedAt > 8.64e15) {
    throw new Error("Invalid USD goal launch timestamp.");
  }
  return startedAt;
}

export function startUsdRevenueGoals(now = Date.now()) {
  const file = launchFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW, 0o600));
  const db = new Database(file, { fileMustExist: true });
  try {
    db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
    return db.transaction(() => {
      db.prepare("INSERT OR IGNORE INTO settings VALUES ('usdLaunchAt', ?)").run(String(now));
      return readLaunch(db);
    }).immediate();
  } finally {
    db.close();
  }
}

function launchTime() {
  const file = launchFile();
  if (!fs.existsSync(file)) return null;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const settings = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'settings'").get();
    return settings ? readLaunch(db) : null;
  } finally {
    db.close();
  }
}

type Cash = {
  cents: number;
  recordedAt: number;
  earliestAt: number;
  latestAt: number;
  adjustments: { cents: number; recordedAt: number }[];
  held: boolean;
};

const emptyPipeline = { quotes: 0, paymentIssues: 0, awaitingPayment: 0, awaitingPaymentCents: 0,
  awaitingDelivery: 0, delivered: 0, paidRepeats: 0 };

function snapshot(startedAt: number) {
  if (!fs.existsSync(path.join(fleetDirectory(), "commercial-pilot.db"))) return { cash: [], pipeline: emptyPipeline };
  const db = openPilotLedger();
  try {
    const orders = commercialPilot(db).list();
    const cash: Cash[] = [];
    for (const { trail, paymentHeld } of orders) {
      const payment = trail.find(row => row.entry.kind === "payment");
      if (payment?.entry.kind !== "payment" || !payment.entry.receipt) continue;
      const recordedAt = Date.parse(payment.recordedAt);
      if (!Number.isFinite(recordedAt)) throw new Error("USD payment date could not be verified.");
      if (recordedAt < startedAt) continue;
      const { receivedAt, receivedOn } = payment.entry.receipt;
      const earliestAt = Date.parse(receivedAt ?? `${receivedOn}T00:00:00Z`);
      const latestAt = receivedAt ? earliestAt : Math.min(earliestAt + dayMs - 1, recordedAt);
      if (latestAt < startedAt) continue;
      const adjustments = trail.flatMap(({ entry, recordedAt }) => entry.kind === "refund" || entry.kind === "reversal"
        ? [{ cents: entry.cents, recordedAt: Date.parse(recordedAt) }] : []);
      if (adjustments.some(row => !Number.isFinite(row.recordedAt))) throw new Error("USD adjustment date could not be verified.");
      cash.push({ cents: payment.entry.cents, recordedAt, earliestAt, latestAt, adjustments, held: paymentHeld });
    }
    const active = orders.filter(order => !order.voided);
    const awaitingPayment = active.filter(order => order.order.kind === "audit" && !order.paymentHeld && !order.money.collectedCents);
    const pipeline = {
      quotes: active.length,
      paymentIssues: active.filter(order => order.paymentHeld).length,
      awaitingPayment: awaitingPayment.length,
      awaitingPaymentCents: awaitingPayment.reduce((total, row) => total + row.order.priceCents, 0),
      awaitingDelivery: active.filter(order => order.structuredPayment && !order.paymentHeld &&
        order.money.netCashCents === order.order.priceCents && !order.deliveryReceipt).length,
      delivered: active.filter(order => !!order.deliveryReceipt).length,
      paidRepeats: active.filter(order => order.repeatPaidOrderId).length,
    };
    return { cash, pipeline };
  } finally {
    db.close();
  }
}

export function usdRevenueGoals(now = Date.now()) {
  const startedAt = launchTime();
  let historyComplete = true;
  let cash: Cash[] = [];
  let pipeline: ReturnType<typeof snapshot>["pipeline"] | null = null;
  if (startedAt !== null) {
    try {
      ({ cash, pipeline } = snapshot(startedAt));
    } catch {
      historyComplete = false;
    }
  }
  const milestones = targets.map(target => {
    const dueAt = startedAt === null ? null : deadline(startedAt, target.id);
    if (dueAt === null || startedAt === null) return { ...target, dueAt, status: "waiting", collectedCents: null, correctedCents: null, gapCents: null };
    if (!historyComplete) return { ...target, dueAt, status: "unverified", collectedCents: null, correctedCents: null, gapCents: null };
    const cutoff = Math.min(now, dueAt);
    let collectedCents = 0;
    let correctedCents = 0;
    let cashUnderReview = false;
    for (const receipt of cash) {
      if (receipt.recordedAt > now || receipt.earliestAt > cutoff) continue;
      const refundedByDeadline = receipt.adjustments.filter(row => row.recordedAt <= cutoff).reduce((total, row) => total + row.cents, 0);
      const refundedToDate = receipt.adjustments.filter(row => row.recordedAt <= now).reduce((total, row) => total + row.cents, 0);
      if (receipt.earliestAt < startedAt || receipt.latestAt > cutoff) {
        cashUnderReview ||= receipt.cents > refundedToDate;
        continue;
      }
      if (receipt.recordedAt <= cutoff) collectedCents += receipt.cents - refundedByDeadline;
      correctedCents += receipt.cents - refundedToDate;
      cashUnderReview ||= receipt.held && receipt.cents > refundedToDate;
    }
    const status = cashUnderReview ? "unverified" : correctedCents >= target.cents ? "met" : now >= dueAt ? "missed" : "open";
    const gapCents = Math.max(0, target.cents - correctedCents);
    const ordersAtExamplePrice = now < dueAt && !cashUnderReview ? Math.ceil(gapCents / 29_900) : null;
    return { ...target, dueAt, status, collectedCents, correctedCents, gapCents, ordersAtExamplePrice };
  });
  return { startedAt, pipeline, milestones, expansionPaused: milestones.some(row => row.status === "missed" ||
    (row.status === "unverified" && row.dueAt !== null && row.dueAt <= now)) };
}

export function checkRevenueExpansion() {
  if (usdRevenueGoals().expansionPaused) {
    throw new RevenueExpansionPaused();
  }
}

export class RevenueExpansionPaused extends Error {
  constructor() {
    super("This USD revenue launch missed a goal or cannot verify a deadline. New discretionary approvals are paused.");
  }
}
