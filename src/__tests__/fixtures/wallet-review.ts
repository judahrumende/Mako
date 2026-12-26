import { randomUUID } from "node:crypto";
import {
  walletAllocationFingerprint, walletAllocationSnapshot,
  type WalletAllocationAuthority, type WalletAllocationIntent, type WalletAllocationReview,
} from "../../dashboard/pay-wallet.js";

// Stand in for #488's saved Chief review and local Owner session. Never open a live wallet.
export function reviewedAllocation(amountCents = 50_000, issuedAt = Date.now()) {
  const current = walletAllocationSnapshot();
  if (!current.recipientName || !current.walletVersion) throw new Error("Fund the fixture wallet first.");
  const review: WalletAllocationReview = {
    operationId: randomUUID(), proposalId: randomUUID(), previewId: randomUUID(),
    scope: { kind: "portfolio" }, recipientId: "chief-of-staff", recipientName: current.recipientName,
    walletVersion: current.walletVersion, seedCents: current.seedCents, amountCents, currency: "AUD",
    budgetRevision: current.budgetRevision, authorityRevision: "local-owner-1",
    before: { walletCents: current.walletCents, budgetCents: current.seedCents },
    after: { walletCents: current.walletCents - amountCents, budgetCents: current.seedCents + amountCents },
    issuedAt, expiresAt: issuedAt + 900_000,
  };
  const intent: WalletAllocationIntent = {
    ...review, reviewedTermsFingerprint: walletAllocationFingerprint(review), approvalId: randomUUID(),
    ownerRef: "owner", sessionRef: "local", confirmedAt: issuedAt,
  };
  const authority: WalletAllocationAuthority = {
    activeExecutor: true, localOwner: true, sessionValid: true, lockdownClear: true, enabled: true,
    scope: { kind: "portfolio" }, ownerRef: "owner", sessionRef: "local", authorityRevision: "local-owner-1",
    approvedFingerprint: intent.reviewedTermsFingerprint, approvalId: intent.approvalId, limitCents: 50_000,
  };
  return { intent, authority };
}
