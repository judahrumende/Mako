import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { fleetDirectory } from "./local-config.js";

const choice = (label: string) => ({ label, options: [false, true] });
const policy = {
  policyVersion: 1,
  fields: {
    research: choice("Research public opportunities"),
    supplierAudits: choice("Quote and deliver supplier audits at AUD 299"),
    manageTeams: choice("Organise exclusive Teams and manage Businesses"),
    customerReplies: choice("Reply to buyers with documented permission"),
    openAi: choice("OpenAI API"),
    tavily: choice("Tavily search"),
    agentMail: choice("AgentMail"),
    inboundOnly: { label: "Restrict contact to inbound enquiries", options: [true, false] },
    monthlyAudCents: { label: "Fleet monthly ceiling (AUD)", options: [0, 1000, 2000, 5000] },
    monthlyUsdCents: { label: "Fleet monthly ceiling (USD)", options: [0, 500, 1000, 2000] },
    reserveAudCents: { label: "Protected reserve (AUD)", options: [1000, 0, 2000, 5000] },
    growthPercent: { label: "Growth share of eligible surplus (%)", options: [0, 10, 20, 30] },
  },
  restrictions: [
    "These terms are recorded only. Dispatch still uses existing approvals and limits. Confirmation does not enable tools, start work or move money.",
    "All Teams share these limits per UTC calendar month. Use approved tools only. No new subscriptions, hardware, borrowing, guarantees, legal registrations, extra personal funds, payout changes or self-raised limits.",
    "Check permission and provider rules before contact. Require active settlement for fulfilment. Refund only verified amounts through the original route.",
    "Honour commitments before closure. Respect Team capacity and require review before retirement.",
    "Protect obligations, reserves and the cumulative Owner payout first. Of eligible earnings, 50% goes to the Owner and 20% to reserves. Leave unused growth funds unspent.",
  ],
};

type Fields = typeof policy.fields;
export type MandateTerms = { [K in keyof Fields]: Fields[K]["options"][number] };
type Decision = { revision: number; confirmedAt: number; policyVersion: number; terms: MandateTerms };
export class MandateError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function validTerms(input: unknown): input is MandateTerms {
  const fields = Object.entries(policy.fields);
  return !!input && typeof input === "object" && Object.keys(input).length === fields.length &&
    fields.every(([key, field]) => field.options.some(option => option === Reflect.get(input, key)));
}

const file = () => path.join(fleetDirectory(), "operating-mandate.db");

function decisions(db: Database.Database, latestOnly = false): Decision[] {
  return db.prepare<[], Omit<Decision, "terms"> & { terms: string }>(
    `SELECT revision, confirmedAt, policyVersion, terms FROM decisions ORDER BY revision DESC ${latestOnly ? "LIMIT 1" : ""}`,
  ).all().map(row => {
    if (row.policyVersion !== policy.policyVersion) throw new Error("Unknown mandate policy.");
    const terms: unknown = JSON.parse(row.terms);
    if (!validTerms(terms)) throw new Error("Invalid saved mandate.");
    return { ...row, terms };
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

export function confirmOperatingMandate(input: unknown) {
  if (!input || typeof input !== "object" || !("confirm" in input) || input.confirm !== true ||
      !("policyVersion" in input) || input.policyVersion !== policy.policyVersion ||
      !("expectedRevision" in input) || typeof input.expectedRevision !== "number" ||
      !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0 || !("terms" in input)) {
    throw new MandateError("Review and confirm the current policy.");
  }
  const terms = input.terms;
  if (!validTerms(terms)) throw new MandateError("Review all mandate choices before confirming.");
  fs.mkdirSync(fleetDirectory(), { recursive: true, mode: 0o700 });
  fs.closeSync(fs.openSync(file(), fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  const db = new Database(file());
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS decisions (
      revision INTEGER PRIMARY KEY, confirmedAt INTEGER NOT NULL, policyVersion INTEGER NOT NULL, terms TEXT NOT NULL
    )`);
    db.transaction(() => {
      const [current] = decisions(db, true);
      if (current && current.revision - 1 === input.expectedRevision && isDeepStrictEqual(terms, current.terms)) return;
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
