import { createHash } from "node:crypto";
import { fleetPaused } from "../state/fleet-state.js";

type Balances = { walletCents: number; budgetCents: number };
type Portfolio = { kind: "portfolio" };
export type WalletAllocationReview = {
  operationId: string; proposalId: string; previewId: string; scope: Portfolio;
  recipientId: "chief-of-staff"; recipientName: string; walletVersion: string;
  seedCents: number; amountCents: number; currency: "AUD";
  budgetRevision: string; authorityRevision: string; before: Balances; after: Balances;
  issuedAt: number; expiresAt: number;
};

export type WalletAllocationIntent = WalletAllocationReview & {
  reviewedTermsFingerprint: string; approvalId: string; ownerRef: string; sessionRef: string; confirmedAt: number;
};

export type WalletAllocationAuthority = {
  activeExecutor: boolean; localOwner: boolean; sessionValid: boolean; lockdownClear: boolean; enabled: boolean;
  scope: Portfolio; ownerRef: string; sessionRef: string; authorityRevision: string;
  approvedFingerprint: string; approvalId: string; limitCents: number;
};

export class WalletAllocationError extends Error {
  constructor(readonly code: "conflict" | "expired" | "forbidden" | "insufficient" | "unconfirmed", message: string) {
    super(message);
  }
}

export function digest(values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

// Fixed field order survives a round trip through Chief history, irrespective of JSON key order.
export function walletAllocationFingerprint(r: WalletAllocationReview) {
  return digest(["wallet-allocation-v1", r.operationId, r.proposalId, r.previewId, r.scope.kind,
    r.recipientId, r.recipientName, r.walletVersion, r.seedCents, r.amountCents, r.currency,
    r.budgetRevision, r.authorityRevision, r.before.walletCents, r.before.budgetCents,
    r.after.walletCents, r.after.budgetCents, r.issuedAt, r.expiresAt]);
}

export function approvalFingerprint(intent: WalletAllocationIntent) {
  return digest([walletAllocationFingerprint(intent), intent.approvalId, intent.ownerRef, intent.sessionRef, intent.confirmedAt]);
}

function portfolio(scope: Portfolio) {
  return scope?.kind === "portfolio" && Object.keys(scope).length === 1;
}

export function checkAuthority(i: WalletAllocationIntent, a: WalletAllocationAuthority) {
  const now = Date.now();
  if (![i.issuedAt, i.confirmedAt, i.expiresAt].every(Number.isSafeInteger) || i.issuedAt <= 0 ||
      i.confirmedAt < i.issuedAt || i.confirmedAt > now || now >= i.expiresAt || now - i.issuedAt >= 900_000) {
    throw new WalletAllocationError("expired", "Review expired. Check the latest figures.");
  }
  if (process.env.ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS !== "1" || a?.enabled !== true ||
      a.activeExecutor !== true || a.localOwner !== true || a.sessionValid !== true || a.lockdownClear !== true ||
      !portfolio(a.scope) || !portfolio(i.scope) || a.ownerRef !== i.ownerRef || a.sessionRef !== i.sessionRef ||
      a.authorityRevision !== i.authorityRevision || a.approvedFingerprint !== i.reviewedTermsFingerprint ||
      a.approvalId !== i.approvalId || !Number.isSafeInteger(a.limitCents) || a.limitCents < i.amountCents || fleetPaused()) {
    throw new WalletAllocationError("forbidden", "A current local Owner approval and active executor are required.");
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function validReview(i: WalletAllocationIntent) {
  return [i.operationId, i.proposalId, i.previewId, i.approvalId].every(id => typeof id === "string" && uuid.test(id)) &&
    [i.ownerRef, i.sessionRef, i.authorityRevision, i.walletVersion, i.recipientName].every(s => typeof s === "string" && s.trim()) &&
    portfolio(i.scope) && i.recipientId === "chief-of-staff" && i.currency === "AUD" &&
    Number.isSafeInteger(i.amountCents) && i.amountCents > 0 && Number.isSafeInteger(i.seedCents) &&
    Number.isSafeInteger(i.before.walletCents) && i.before.budgetCents === i.seedCents &&
    i.after.walletCents === i.before.walletCents - i.amountCents && i.after.budgetCents === i.seedCents + i.amountCents &&
    Number.isSafeInteger(i.after.budgetCents);
}
