import type Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { fleetPaused } from "../state/fleet-state.js";
import { operationStore } from "./commercial-mandate.js";

const classes = ["introduction", "reply", "follow-up", "sample"] as const;
export type CommunicationClass = typeof classes[number];
export type CommunicationScope = {
  businessId: string; seller: string; offerId: string; recipients: string[]; channel: "email";
  classes: CommunicationClass[]; maxPerRecipient: number; windowHours: number; maxPerWindow: number; expiresAt: number;
};
type Revision = { businessId: string; seller: string; revision: number; enabled: boolean; at: number; scope: CommunicationScope };
export type CommunicationEvidence = {
  businessId: string; seller: string; offerId: string; recipient: string; channel: string; messageClass: string;
  permission: string; lawful: boolean; platformAllowed: boolean; disclosure: boolean; owned: boolean;
  optedOut: boolean; termsUnchanged: boolean; fundsAvailable: boolean; lockdownClear: boolean;
  recipientCount: number; windowCount: number;
  introduction?: {
    buyerId:string; source:string; observedAt:number; permissionRevision:number;
    permissionEvidence:string; permissionExpiresAt:number; sellerBindingRevision:number;
  };
};

function validId(v: unknown): v is string {
  return typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(v);
}
function email(v: unknown): v is string {
  return typeof v === "string" && v.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(v) && v === v.toLowerCase();
}
function positive(v: unknown, max: number): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= max;
}
function validateScope(value: unknown): CommunicationScope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Review the communication scope.");
  const s = value as CommunicationScope;
  if (!validId(s.businessId) || !email(s.seller) || !validId(s.offerId) || s.channel !== "email" ||
      !Array.isArray(s.recipients) || !s.recipients.length || s.recipients.length > 1000 ||
      !s.recipients.every(email) || new Set(s.recipients).size !== s.recipients.length ||
      !Array.isArray(s.classes) || !s.classes.length || !s.classes.every(c => classes.includes(c)) ||
      new Set(s.classes).size !== s.classes.length || !positive(s.maxPerRecipient, 100) ||
      !positive(s.windowHours, 8760) || !positive(s.maxPerWindow, 10000) ||
      !Number.isSafeInteger(s.expiresAt) || s.expiresAt <= Date.now()) throw Error("Review the communication scope and expiry.");
  return { businessId: s.businessId, seller: s.seller, offerId: s.offerId, recipients: [...s.recipients],
    channel: s.channel, classes: [...s.classes], maxPerRecipient: s.maxPerRecipient,
    windowHours: s.windowHours, maxPerWindow: s.maxPerWindow, expiresAt: s.expiresAt };
}
function history(db: Database.Database): Revision[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='communication_revisions'").get()) return [];
  return (db.prepare("SELECT body FROM communication_revisions ORDER BY seq").all() as { body: string }[])
    .map(row => JSON.parse(row.body) as Revision);
}
export function communicationMandate() {
  const path = join(fleetDirectory(), "commercial-operation.db");
  const rows = existsSync(path) ? operationStore(false, history) : [];
  const current = new Map<string, Revision>();
  for (const row of rows) current.set(JSON.stringify([row.businessId, row.seller]), row);
  return { enabled: [...current.values()].some(r => r.enabled), scopes: [...current.values()], history: rows };
}
export function decideCommunication(scopeInput: unknown, revision: unknown, approved: unknown) {
  if (approved !== true) throw Error("Approve the standing communication scope.");
  const scope = validateScope(scopeInput);
  return append(scope.businessId, scope.seller, revision, scope);
}
export function revokeCommunication(businessId: unknown, seller: unknown, revision: unknown) {
  if (!validId(businessId) || !email(seller)) throw Error("Review the communication scope.");
  return append(businessId, seller, revision, null);
}
function append(businessId: string, seller: string, revision: unknown, scope: CommunicationScope | null) {
  return operationStore(true, db => db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS communication_revisions(seq INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    const previous = history(db).filter(r => r.businessId === businessId && r.seller === seller).at(-1);
    if (!Number.isSafeInteger(revision) || (previous?.revision ?? 0) !== revision) throw Error("Communication authority changed. Refresh before saving.");
    if (!scope && !previous?.enabled) throw Error("No enabled communication authority to revoke.");
    const next: Revision = { businessId, seller, revision: (previous?.revision ?? 0) + 1,
      enabled: !!scope, at: Date.now(), scope: scope ?? previous!.scope };
    db.prepare("INSERT INTO communication_revisions(body) VALUES(?)").run(JSON.stringify(next));
    return next;
  }).immediate());
}

// Dispatch callers must assemble evidence from current authoritative records, never from model or HTTP input.
// Revision is pinned to the queued effect. Every failed or missing check denies dispatch.
export function communicationEligibility(e: CommunicationEvidence, revision: number, now = Date.now()) {
  const row = communicationMandate().scopes.find(r => r.businessId === e.businessId && r.seller === e.seller);
  return evaluate(e, revision, now, row, fleetPaused());
}
function evaluate(e: CommunicationEvidence, revision: number, now: number, row: Revision | undefined, paused: boolean) {
  const reasons: string[] = [];
  if (!row?.enabled) reasons.push("No enabled authority for this Business and seller.");
  if (!row || row.revision !== revision) reasons.push("Authority revision changed.");
  const scope = row?.scope;
  if (scope) {
    if (scope.expiresAt <= now) reasons.push("Authority expired.");
    if (scope.offerId !== e.offerId || scope.channel !== e.channel ||
        !scope.recipients.includes(e.recipient) || !scope.classes.some(c => c === e.messageClass)) reasons.push("Outside the approved scope.");
    if (!Number.isSafeInteger(e.recipientCount) || e.recipientCount < 0 || e.recipientCount >= scope.maxPerRecipient ||
        !Number.isSafeInteger(e.windowCount) || e.windowCount < 0 || e.windowCount >= scope.maxPerWindow) reasons.push("Frequency or volume limit reached.");
  }
  if (e.permission !== "confirmed") reasons.push("Recipient permission is unknown or withdrawn.");
  if (e.lawful !== true || e.platformAllowed !== true) reasons.push("Channel eligibility is unconfirmed.");
  if (e.disclosure !== true || e.owned !== true) reasons.push("Disclosure or conversation ownership is unconfirmed.");
  if (e.optedOut !== false) reasons.push("Recipient has opted out or preference is unknown.");
  if (e.termsUnchanged !== true) reasons.push("New commitments require Owner approval.");
  if (e.fundsAvailable !== true) reasons.push("Available funds and reserves are unconfirmed.");
  if (paused || e.lockdownClear !== true) reasons.push("Fleet paused or lockdown status unconfirmed.");
  return { allowed: reasons.length === 0, revision: row?.revision ?? null, reasons };
}

// The preview uses an explicitly hypothetical recipient permission and zero prior sends.
// It never creates authority, queues work, or contacts a provider.
export function previewCommunication(input: unknown) {
  const scope = validateScope(input);
  const now = Date.now();
  const row: Revision = { businessId: scope.businessId, seller: scope.seller, scope, revision: 1, enabled: true, at: now };
  const e: CommunicationEvidence = {
    businessId: scope.businessId, seller: scope.seller, offerId: scope.offerId, recipient: scope.recipients[0],
    channel: scope.channel, messageClass: scope.classes[0], permission: "confirmed", lawful: true,
    platformAllowed: true, disclosure: true, owned: true, optedOut: false, termsUnchanged: true,
    fundsAvailable: true, lockdownClear: true, recipientCount: 0, windowCount: 0,
  };
  return {
    example: { seller: e.seller, recipient: e.recipient, offerId: e.offerId, messageClass: e.messageClass,
      subject: `About ${e.offerId}`,
      body: `Hello,\n\nWe are contacting you about ${e.offerId}. Please reply if you would like to discuss it. If you prefer not to hear from us, please tell us and we will stop.\n\n${e.seller}` },
    permitted: evaluate(e, 1, now, row, fleetPaused()),
    unknownPermission: evaluate({ ...e, permission: "unknown" }, 1, now, row, false),
    revoked: evaluate(e, 1, now, { ...row, enabled: false, revision: 2 }, false),
    paused: evaluate(e, 1, now, row, true),
    lockdown: evaluate({ ...e, lockdownClear: false }, 1, now, row, false),
    expired: evaluate(e, 1, scope.expiresAt, row, false),
  };
}
