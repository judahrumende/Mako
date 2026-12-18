import { workerRetired } from "./worker-retirement-state.js";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { agentDirectory, agentIds, fleetDirectory, stateFile } from "./fleet-paths.js";
import { monthlyCommitments } from "./state/provider-commitments.js";
import { operatingUsdCommitments } from "./operating-expenses.js";
import { priorityHeadroom, runningPriority } from "./state/dispatch-priority.js";
import { agentPauses, fleetPaused, requireExecutionHost } from "./state/fleet-state.js";

const choice = (label: string, initial = false) => ({ label, unit: "boolean", options: [initial, !initial] });
const cents = (label: string, options: number[]) => ({ label, unit: "cents", options });
const originalPolicy = {
  policyVersion: 1,
  fields: {
    research: choice("Research public opportunities"),
    supplierAudits: choice("Quote and deliver supplier audits at AUD 299"),
    manageTeams: choice("Organise exclusive Teams and manage Businesses"),
    customerReplies: choice("Reply to buyers with documented permission"),
    openAi: choice("OpenAI API"),
    tavily: choice("Tavily search"),
    agentMail: choice("AgentMail"),
    inboundOnly: choice("Restrict contact to inbound enquiries", true),
    monthlyAudCents: cents("Fleet monthly ceiling (AUD)", [0, 1000, 2000, 5000, 30000]),
    monthlyUsdCents: cents("Fleet monthly ceiling (USD)", [0, 500, 1000, 2000]),
    reserveAudCents: cents("Protected reserve (AUD)", [1000, 0, 2000, 5000]),
    growthPercent: { label: "Growth share of eligible surplus (%)", unit: "percent", options: [0, 10, 20, 30] },
  },
  restrictions: [
    "These terms are recorded only. Dispatch still uses existing approvals and limits. Confirmation does not enable tools, start work or move money.",
    "All Teams share these limits per UTC calendar month. Use approved tools only. No new subscriptions, hardware, borrowing, guarantees, legal registrations, extra personal funds, payout changes or self-raised limits.",
    "Check permission and provider rules before contact. Require active settlement for fulfilment. Refund only verified amounts through the original route.",
    "Honour commitments before closure. Respect Team capacity and require review before retirement.",
    "Protect obligations, reserves and the cumulative Owner payout first. Of eligible earnings, 50% goes to the Owner and 20% to reserves. Leave unused growth funds unspent.",
  ],
};

const recordedPolicy = {
  policyVersion: 2,
  fields: {
    ...originalPolicy.fields,
    manageTeams: choice("Manage exclusive Teams and start, organise or close permitted Businesses"),
  },
  restrictions: [
    originalPolicy.restrictions[0],
    "The Principal may act only within the selected activities. Settle customer and financial obligations before closing a Business. Closure does not retire a Worker.",
    "Chiefs may recruit, review, reassign and retire Workers only within their own Team and its capacity. Retirement requires repeated role-specific findings on comparable assignments during review and a follow-up period. Exclude lack of work, outages and upstream failures. Time alone never justifies retirement.",
    "During follow-up, the managing Chief must try improvement or reassignment, then recheck the evidence and present the strongest case for keeping the Worker. The Principal adjudicates. Defer the decision until a Principal is in place. Keep the Worker on a tie or weak evidence.",
    "After an adverse ruling, the managing Chief must stop new work for the Worker and settle or transfer outstanding obligations before retirement. Only the managing Chief may retire the Worker and must remove active access and preserve required history.",
    "For enquiries, quotes, negotiations, support, requested follow-ups and delivery, recheck documented recipient permission and provider rules at dispatch. Honour opt-outs. Require active settlement before work and delivery.",
    "Price within approved limits based on demand, costs and capacity. Decline work the fleet cannot afford or deliver.",
    "Refund only verified eligible transactions under a defined refund policy and provider authority, through the original payment route. Total refunds must not exceed the original receipt. Prevent duplicates, protect reserves and hold disputed or uncertain cases. Reconcile uncertain outcomes before another attempt.",
    "All Teams share the monthly ceilings per UTC calendar month. Recruitment cannot increase them. Use only available, authorised funds, never anticipated receipts, protected payouts or additional personal funds.",
    "Protect obligations, reserves and the cumulative Owner payout before reinvestment. Subject to tighter limits, allocate 50% of eligible surplus to additional Owner earnings, 20% to additional reserves and the chosen growth share up to 30%. Leave unused growth funds unspent. The payout calendar governs timing and reversals.",
    "Use only approved tools. Limit purchases to the approved catalogue and spending ceiling. Check benefit, usage, alternatives and cancellation terms. No unapproved recurring commitments.",
    "On expiry, try supported renewal or an authorised alternative. Otherwise suspend the affected activity and show remedies on Home and Live. Reconnection still requires Continue.",
    "No autonomous payout destination changes, access to additional personal accounts, borrowing, guarantees, hardware purchases, legal registrations or self-raised limits. Never bypass consent, provider restrictions or financial and audit controls.",
    "The Owner can inspect records and recovery, pause the fleet, Businesses or agents, lower limits, change future goals and resume eligible work. Existing approvals still apply.",
  ],
};

const policy = {
  ...recordedPolicy,
  policyVersion: 3,
  restrictions: [
    "These choices restrict queued and future actions across the fleet. Existing approvals and tighter limits still apply. Confirmation does not enable tools, start work or move money.",
    ...recordedPolicy.restrictions.slice(1),
  ],
};

type Fields = typeof policy.fields;
export type MandateTerms = { [K in keyof Fields]: Fields[K]["options"][number] };
type Decision = { revision: number; confirmedAt: number; policyVersion: number; terms: MandateTerms };
export class MandateError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export class InsufficientHeadroom extends MandateError {
  constructor(message: string, readonly requiredNanos: number) { super(message, 403); }
}

function validTerms(input: unknown, definitions: Fields): input is MandateTerms {
  const fields = Object.entries(definitions);
  return !!input && typeof input === "object" && Object.keys(input).length === fields.length &&
    fields.every(([key, field]) => field.options.some(option => option === Reflect.get(input, key)));
}

const file = () => path.join(fleetDirectory(), "operating-mandate.db");

function decisions(db: Database.Database) {
  return db.prepare<[], Omit<Decision, "terms"> & { terms: string }>(
    "SELECT revision, confirmedAt, policyVersion, terms FROM decisions ORDER BY revision DESC",
  ).all().map((row, index, rows) => {
    const definition = [originalPolicy, recordedPolicy, policy].find(candidate => candidate.policyVersion === row.policyVersion);
    if (!definition) throw new Error("Unknown mandate policy.");
    if (row.revision !== rows.length - index || !Number.isSafeInteger(row.confirmedAt) ||
        row.confirmedAt <= 0 || !Number.isFinite(new Date(row.confirmedAt).getTime())) {
      throw new Error("Invalid mandate history.");
    }
    const terms: unknown = JSON.parse(row.terms);
    if (!validTerms(terms, definition.fields)) throw new Error("Invalid saved mandate.");
    return { ...definition, revision: row.revision, confirmedAt: row.confirmedAt, terms };
  });
}

export function operatingMandate() {
  const stat = fs.lstatSync(file(), { throwIfNoEntry: false });
  if (!stat) return { ...policy, current: null, previous: [] };
  if (!stat.isFile()) throw new Error("Invalid mandate file.");
  const db = new Database(file(), { readonly: true, fileMustExist: true });
  try {
    const [current, ...previous] = decisions(db);
    return { ...policy, current: current ?? null, previous };
  } finally {
    db.close();
  }
}

type Permission = { [K in keyof MandateTerms]: MandateTerms[K] extends boolean ? K : never }[keyof MandateTerms];
type Requirement = Exclude<Permission, "inboundOnly"> | "outboundContact"
  | { auditCents: number }
  | { usdNanos: number }
  | { growthCommittedCents: number; growthAllocationCents: number }
  | { monthlyAudCents: number; remainingCashCents: number };

function blockedField(terms: MandateTerms, requirement: Requirement): keyof MandateTerms | undefined {
  if (requirement === "outboundContact") return terms.inboundOnly ? "inboundOnly" : undefined;
  if (typeof requirement === "string") return terms[requirement] ? undefined : requirement;
  if ("auditCents" in requirement) {
    return terms.supplierAudits && requirement.auditCents === 29_900 ? undefined : "supplierAudits";
  }
  if ("usdNanos" in requirement) {
    return requirement.usdNanos <= terms.monthlyUsdCents * 10_000_000 ? undefined : "monthlyUsdCents";
  }
  if ("growthCommittedCents" in requirement) {
    return requirement.growthCommittedCents > requirement.growthAllocationCents ? "growthPercent" : undefined;
  }
  if (requirement.monthlyAudCents > terms.monthlyAudCents) return "monthlyAudCents";
  if (requirement.remainingCashCents < terms.reserveAudCents) return "reserveAudCents";
}

export function activeMandate() {
  try {
    const current = operatingMandate().current;
    return current && current.policyVersion >= 3 ? current : null;
  } catch {
    throw new MandateError("The operating mandate could not be verified. Check the saved policy before dispatch.", 503);
  }
}

function currentPauses(agentId: string) {
  try {
    const directory = agentDirectory(agentId);
    const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isDirectory()) throw new Error("Agent directory unavailable.");
    const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true, timeout: 100 });
    try { return agentPauses(db); } finally { db.close(); }
  } catch {
    throw new MandateError("The agent’s pause status could not be verified.", 503);
  }
}

export function requireDispatch(agentId: string, ...requirements: Requirement[]) {
  requireExecutionHost();
  if (workerRetired(agentId)) throw new MandateError("Worker retired. Active access has been removed.", 403);
  if (fleetPaused()) throw new MandateError("Fleet paused. Resume operations on Home.", 403);
  const pauses = currentPauses(agentId);
  if (pauses?.agent) throw new MandateError("Agent paused. Check the agent’s details.", 403);
  if (pauses?.business) throw new MandateError("Business paused. Check the agent’s details.", 403);
  if (requirements.length) requireMandate(...requirements);
}

export function requireChiefDispatch(...requirements: Requirement[]) {
  requireDispatch("chief-of-staff", ...requirements);
}

export function requireMandate(...requirements: Requirement[]) {
  const current = activeMandate();
  if (!current) return;
  for (const requirement of requirements) {
    const key = blockedField(current.terms, requirement);
    if (key) throw new MandateError(`The operating mandate revision ${current.revision} blocks this action. Review "${current.fields[key].label}".`, 403);
  }
}

type BusinessCosts = { monthlyMills: number; unreportedReadCalls: number };

export function remainingFleetUsdNanos(terms: MandateTerms, business: BusinessCosts, now: number, current?: Database.Database, priority?: number) {
  let nanos = 0;
  if (current) nanos += monthlyCommitments(current, now);
  for (const id of agentIds()) {
    const file = stateFile(agentDirectory(id));
    if (current?.name === file) continue;
    const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 100 });
    try {
      nanos += monthlyCommitments(db, now);
      if (priority && priority > 1) nanos += priorityHeadroom(db, priority);
    } finally { db.close(); }
  }
  return remainingAfterCommitments(terms, business, nanos + operatingUsdCommitments(now));
}

export function remainingAfterCommitments(terms: MandateTerms, business: BusinessCosts, modelNanos: number) {
  if (business.unreportedReadCalls) throw new Error("Unverified mailbox cost.");
  const nanos = modelNanos + business.monthlyMills * 1_000_000;
  if (!Number.isSafeInteger(nanos) || nanos < 0) throw new Error("Unverified USD commitments.");
  return Math.max(0, terms.monthlyUsdCents * 10_000_000 - nanos);
}

export function withUsdReservation<T>(business: (now: number) => BusinessCosts, reserve: (check: (nanos: number | null | "mailbox-read") => void) => T,
  current?: Database.Database): T {
  if (!activeMandate()) return reserve(() => {});
  const db = new Database(file(), { fileMustExist: true });
  try {
    return db.transaction(() => {
      const [decision] = decisions(db);
      return reserve(nanos => {
        let remaining;
        try {
          if (nanos !== "mailbox-read" && (nanos === null || !Number.isSafeInteger(nanos) || nanos <= 0)) throw new Error("Unverified reservation.");
          const now = Date.now();
          remaining = remainingFleetUsdNanos(decision.terms, business(now), now, current, current && runningPriority(current));
        } catch {
          throw new MandateError(`The operating mandate revision ${decision.revision} requires verified USD headroom before dispatch.`, 503);
        }
        if (nanos === "mailbox-read" ? !remaining : nanos > remaining) {
          const message = `The operating mandate revision ${decision.revision} blocks this action. Review "${decision.fields.monthlyUsdCents.label}".`;
          if (typeof nanos === "number") throw new InsufficientHeadroom(message, nanos);
          throw new MandateError(message, 403);
        }
      });
    }).immediate();
  } finally { db.close(); }
}

type SalesContact = { inbound: boolean; auditCents: number };

export function requireSalesContact(contact: SalesContact) {
  if (contact.inbound) requireChiefDispatch("customerReplies", contact);
  else requireChiefDispatch("customerReplies", contact, "outboundContact");
}

export function confirmOperatingMandate(input: unknown) {
  if (!input || typeof input !== "object" || !("confirm" in input) || input.confirm !== true ||
      !("policyVersion" in input) || input.policyVersion !== policy.policyVersion ||
      !("expectedRevision" in input) || typeof input.expectedRevision !== "number" ||
      !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || !("terms" in input)) {
    throw new MandateError("Review and confirm the current policy.");
  }
  const terms = input.terms;
  if (!validTerms(terms, policy.fields)) throw new MandateError("Review all mandate choices before confirming.");
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(file(), fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  const db = new Database(file());
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS decisions (
      revision INTEGER PRIMARY KEY, confirmedAt INTEGER NOT NULL, policyVersion INTEGER NOT NULL, terms TEXT NOT NULL
    )`);
    db.transaction(() => {
      const [current] = decisions(db);
      if (current?.policyVersion === policy.policyVersion && current.revision - 1 === input.expectedRevision &&
          isDeepStrictEqual(terms, current.terms)) return;
      if ((current?.revision ?? 0) !== input.expectedRevision) {
        throw new MandateError("The mandate changed. Reload and review the latest terms.", 409);
      }
      db.prepare("INSERT INTO decisions (confirmedAt, policyVersion, terms) VALUES (?, ?, ?)")
        .run(Date.now(), policy.policyVersion, JSON.stringify(terms));
    }).immediate();
  } finally {
    db.close();
  }
  return operatingMandate();
}
