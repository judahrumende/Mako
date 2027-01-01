import { syncAllocationDecision } from "./command-decisions.js";
import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { IncomingMessage } from "node:http";
import { cents, readFinanceProjection } from "../manual-finance.js";
import { fleetPaused } from "../state/fleet-state.js";
import { allocateReviewedWallet, recoverWalletAllocation, WalletAllocationError, type WalletAllocationIntent,
  walletAllocationFingerprint, walletAllocationSnapshot, type WalletAllocationAuthority,
  type WalletAllocationReview } from "../dashboard/pay-wallet.js";
import { CommandRejection, localCommandsEnabled, type CommandRequest, type LocalCommandHandler } from "./command-records.js";
import { conversationIdentifier, readConversationAgent, withConversationAgent } from "./conversation-records.js";
import { resolveCommand } from "./command-resolver.js";

const chief = "chief-of-staff";
type Access = Omit<WalletAllocationAuthority, "approvalId" | "approvedFingerprint"> & { validUntil: number };
// Only an authenticated runtime can supply this. References must be opaque, never bearer tokens.
// The exclusion guard must hold the active fleet lease for the entire synchronous callback.
export interface AllocationAuthority {
  read(request: IncomingMessage): Access | undefined;
  withExecutor?<T>(run: () => T): T;
}
export type AllocationContext = { request: IncomingMessage; authority?: AllocationAuthority };

function refuse(): never {
  throw new CommandRejection(403, "forbidden", "Review on your Mac. This allocation requires local Owner access.");
}
function conflict(): never {
  throw new CommandRejection(409, "conflict", "This review has changed. Check the latest figures.");
}

function owner({ request, authority }: AllocationContext) {
  const peer = request.socket.remoteAddress;
  if (peer !== "127.0.0.1" && peer !== "::ffff:127.0.0.1" && peer !== "::1" ||
      Object.keys(request.headers).some(key => /^(forwarded$|via$|x-forwarded|x-real-ip|x-original-|x-mako-|x-archipelago-|cf-connecting-ip|true-client-ip)/i.test(key)) ||
      request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin") refuse();
  const access = authority?.read(request);
  if (!access || access.localOwner !== true || access.sessionValid !== true || access.scope?.kind !== "portfolio" ||
      Object.keys(access.scope).length !== 1 || !Number.isSafeInteger(access.validUntil) || access.validUntil <= Date.now() ||
      ![access.ownerRef, access.sessionRef, access.authorityRevision].every(value => typeof value === "string" && value.trim()) ||
      !Number.isSafeInteger(access.limitCents) || access.limitCents < 0) refuse();
  return access;
}

export function localOwnerSession(context: AllocationContext) {
  const { ownerRef, authorityRevision, lockdownClear } = owner(context);
  return { ownerRef, authorityRevision, lockdownClear };
}

export function allocationOwner(context: AllocationContext) {
  return owner(context).ownerRef;
}

// Use the same authenticated local Owner for all funding disclosures. Reading
// a decision needs no execution authority and cannot confer it.
export function fundingDecisionOwner(context: AllocationContext) {
  if (!context.authority) return;
  try {
    const access = owner(context);
    if (access.lockdownClear === true) return access.ownerRef;
  } catch { /* An unavailable or revoked session cannot disclose a decision. */ }
}

function policy(access: Access) {
  return createHash("sha256").update(JSON.stringify([access.ownerRef, access.sessionRef, access.authorityRevision,
    access.limitCents, access.validUntil, access.enabled, access.activeExecutor, access.lockdownClear,
    process.env.ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS, fleetPaused()])).digest("hex");
}

export function fundingInstruction(text: string) {
  const result = resolveCommand({ text, scope: { kind: "portfolio" } });
  if (result.status !== "resolved" || result.operations.length !== 1) return;
  const [op] = result.operations;
  if (op.kind === "proposal" && op.subject === "operating-funds") return op;
}

export function allocationProposal(context: AllocationContext): LocalCommandHandler {
  return (request, observedAt) => {
    const op = fundingInstruction(request.text);
    if (!op) return;
    return prepareAllocation(context, request, op, observedAt);
  };
}

export function prepareAllocation(context: AllocationContext, request: CommandRequest,
  op: NonNullable<ReturnType<typeof fundingInstruction>>, observedAt: number) {
  const access = owner(context);
  if (op.source !== "wallet" || op.mode !== "by" || request.modelSelection || request.scope.kind !== "portfolio") {
    throw new CommandRejection(422, "clarify", "Specify the amount to allocate from your Owner wallet.");
  }
  try { cents(op.amountCents); } catch { throw new CommandRejection(422, "amount", "Choose a valid AUD amount."); }
  return {
    version: 1 as const, kind: "proposal", operationType: "wallet_allocation", state: "needs_approval" as const, observedAt,
    proposalId: randomUUID(), amountCents: op.amountCents, ownerRef: access.ownerRef, revision: 1,
    currency: "AUD", output: "Owner wallet allocation",
    rows: [], sources: [], coverage: { assessed: 0, missing: 0, total: 0 }, next: [], jobId: null, approvalId: null,
  };
}

type Operation = {
  id: string; proposalId: string; state: string; revision: number; archived: number;
  canonicalArgs: string; payload: string; accepted: string | null; sourceEventId: string | null;
};
type Preview = WalletAllocationReview & { reserveCents: number; reviewedTermsFingerprint: string };
function load(db: Database.Database, id: string, access: Pick<Access, "ownerRef">) {
  const row = db.prepare<[string], Operation>(`SELECT o.id,o.proposalId,o.state,o.revision,o.canonicalArgs,c.archived,e.payload,e.sourceEventId,
      (SELECT payload FROM cc_events WHERE operationId=o.id AND type='accepted' ORDER BY sequence DESC LIMIT 1) AS accepted
    FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId JOIN chief_conversations c ON c.id=t.conversationId
    JOIN cc_events e ON e.operationId=o.id AND e.sequence=o.revision
    WHERE o.id=? AND o.type='wallet_allocation' AND t.kind IN ('proposal','compound')`).get(id);
  if (!row) throw new CommandRejection(404, "absent", "This proposal is unavailable.");
  const args: { ownerRef: string; amountCents: number } = JSON.parse(row.canonicalArgs);
  if (access.ownerRef !== args.ownerRef) refuse();
  return { ...row, amountCents: args.amountCents };
}
type Saved = ReturnType<typeof load>;

function record(db: Database.Database, op: Saved, actor: string, state: string, payload: unknown, sourceId?: string) {
  const at = Date.now();
  const revision = op.revision + 1;
  const changed = db.prepare(`UPDATE cc_operations SET state=?,revision=?,updatedAt=?,receiptRef=? WHERE id=? AND revision=?`)
    .run(state, revision, at, state === "completed" ? op.id : null, op.id, op.revision);
  if (changed.changes !== 1) conflict();
  db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload,sourceEventId)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(randomUUID(), op.id, revision, state, actor, at, revision, JSON.stringify(payload), sourceId ?? null);
  if (state === "shortfall" || state === "review" || state === "cancelled") syncAllocationDecision(db, op.id);
}

function preview(op: Saved, access: Access) {
  const current = walletAllocationSnapshot();
  const { recipientName, recipientId, walletVersion, walletCents, seedCents, budgetRevision, reserveCents } = current;
  const { amountCents, proposalId } = op;
  if (walletCents < amountCents) return { shortfallCents: amountCents - walletCents, walletCents };
  if (!recipientName || !walletVersion || !readFinanceProjection((_, f) => f.baseBudget().configured)) {
    throw new CommandRejection(409, "unavailable", "Check the Chief, wallet and operating budget in Pay.");
  }
  try { cents(seedCents + amountCents); }
  catch { throw new CommandRejection(422, "amount", "This would exceed the operating budget limit."); }
  const issuedAt = Date.now();
  const review: WalletAllocationReview = {
    operationId: op.id, proposalId, previewId: randomUUID(), scope: { kind: "portfolio" },
    recipientName, recipientId, walletVersion, seedCents, amountCents, currency: "AUD", budgetRevision,
    authorityRevision: policy(access), before: { walletCents, budgetCents: seedCents },
    after: { walletCents: walletCents - amountCents, budgetCents: seedCents + amountCents },
    issuedAt, expiresAt: Math.min(issuedAt + 900_000, access.validUntil),
  };
  return { ...review, reserveCents, reviewedTermsFingerprint: walletAllocationFingerprint(review) };
}

function project(op: Saved, context: AllocationContext, access: Access) {
  const base = { operationId: op.id, proposalId: op.proposalId, revision: op.revision, amountCents: op.amountCents,
    currency: "AUD", state: op.state, canConfirm: false };
  if (op.state === "accepted" || op.state === "completed") {
    const evidence = recoverWalletAllocation(savedIntent(op));
    if (evidence.status !== "committed") return { ...base, state: "unconfirmed" };
    const { id, amount, recipient, balance, seed, at } = evidence.receipt;
    let current = null;
    try {
      const wallet = walletAllocationSnapshot();
      current = { walletCents: wallet.walletCents, budgetCents: wallet.seedCents };
    } catch { /* Original evidence remains available when today's totals cannot be checked. */ }
    return { ...base, state: "completed", receipt: { id, amount, recipient, balance, seed, at }, current };
  }
  if (op.state === "shortfall") {
    const { walletCents, shortfallCents } = JSON.parse(op.payload);
    return { ...base, walletCents, shortfallCents };
  }
  if (op.state !== "review") return base;
  const review: Preview = JSON.parse(op.payload);
  const { previewId, before, after, issuedAt, expiresAt, reserveCents, recipientName } = review;
  const details = { ...base, previewId, before, after, issuedAt, expiresAt, reserveCents, recipientName };
  if (Date.now() >= expiresAt || Date.now() < issuedAt) return { ...details, state: "expired" };
  const wallet = walletAllocationSnapshot();
  if (wallet.walletVersion !== review.walletVersion || wallet.budgetRevision !== review.budgetRevision ||
      wallet.recipientName !== recipientName || review.authorityRevision !== policy(access)) return { ...details, state: "conflict" };
  return { ...details, canConfirm: !op.archived && localCommandsEnabled() && !!context.authority?.withExecutor &&
    access.enabled === true && access.activeExecutor === true && access.lockdownClear === true && !fleetPaused() &&
    access.limitCents >= op.amountCents && process.env.ARCHIPELAGO_COMMAND_CENTRE_ALLOCATIONS === "1" };
}

export function allocationStatus(id: string, context: AllocationContext) {
  const access = owner(context);
  return readConversationAgent(chief, db => project(load(db, id, access), context, access));
}

function input(body: unknown, keys: string[]) {
  if (!body || typeof body !== "object" || Object.keys(body).length !== keys.length ||
      !keys.every(key => Object.hasOwn(body, key)) || !("expectedRevision" in body) || !Number.isSafeInteger(body.expectedRevision)) {
    throw new CommandRejection(400, "invalid", "Use the controls on the current review.");
  }
  return body as Record<string, unknown>;
}

export function changeAllocation(id: string, action: string, body: unknown, context: AllocationContext) {
  if (action === "confirm") return confirm(id, body, context);
  owner(context);
  const cancel = action === "cancel";
  if (!cancel && action !== "preview") refuse();
  const data = input(body, cancel ? ["expectedRevision", "cancellationId"] : ["expectedRevision"]);
  const cancellationId = cancel ? conversationIdentifier(data.cancellationId) : undefined;
  return withConversationAgent(chief, db => db.transaction(() => {
    const access = owner(context);
    const op = load(db, id, access);
    if (cancel && op.state === "cancelled" && op.sourceEventId === cancellationId && op.revision - 1 === data.expectedRevision) {
      return project(op, context, access);
    }
    if (op.revision !== data.expectedRevision || !["needs_approval", "review", "shortfall", "conflict"].includes(op.state)) conflict();
    if (!cancel && (!localCommandsEnabled() || op.archived || access.lockdownClear !== true)) refuse();
    if (cancel) record(db, op, access.ownerRef, "cancelled", {}, cancellationId);
    else {
      const terms = preview(op, access);
      record(db, op, access.ownerRef, "shortfallCents" in terms ? "shortfall" : "review", terms);
    }
    return project(load(db, id, access), context, access);
  }).immediate());
}

export function cancelBoundProposal(db: Database.Database, operationId: string, revision: number,
  cancellationId: string, context: AllocationContext) {
  if (!db.inTransaction) throw Error("A proposal cancellation requires an atomic command transaction.");
  const access = owner(context);
  const op = load(db, operationId, access);
  if (op.revision !== revision || !["needs_approval", "review", "shortfall", "conflict"].includes(op.state)) conflict();
  record(db, op, access.ownerRef, "cancelled", {}, cancellationId);
  return { operationId, state: "cancelled", output: "Proposal cancelled." };
}

function savedIntent(op: Saved) {
  if (!op.accepted) conflict();
  const intent: WalletAllocationIntent = JSON.parse(op.accepted);
  if (intent.operationId !== op.id || intent.proposalId !== op.proposalId || intent.amountCents !== op.amountCents ||
      walletAllocationFingerprint(intent) !== intent.reviewedTermsFingerprint) conflict();
  return intent;
}

// A review can depend on a committed allocation, never on a preview or a chat acknowledgement.
export function allocationCommitted(db: Database.Database, id: string, ownerRef: string) {
  const op = load(db, id, { ownerRef });
  return !op.archived && (op.state === "accepted" || op.state === "completed") &&
    recoverWalletAllocation(savedIntent(op)).status === "committed";
}

// Pay calls this inside its own writer transaction, including once just before commit.
// Re-open the durable acceptance and live session independently of the request body.
function currentAuthority(id: string, context: AllocationContext): WalletAllocationAuthority {
  const access = owner(context);
  const op = readConversationAgent(chief, db => load(db, id, access));
  if (op.archived || op.state !== "accepted" || !localCommandsEnabled()) refuse();
  const intent = savedIntent(op);
  return { ...access, authorityRevision: policy(access), approvedFingerprint: intent.reviewedTermsFingerprint,
    approvalId: intent.approvalId };
}

function accept(id: string, context: AllocationContext, approvalId: string, previewId: string, expectedRevision: number) {
  return withConversationAgent(chief, db => db.transaction(() => {
    const access = owner(context);
    const op = load(db, id, access);
    if (op.state === "accepted" || op.state === "completed") {
      const prior = savedIntent(op);
      if (prior.approvalId !== approvalId || prior.previewId !== previewId ||
          prior.sessionRef !== access.sessionRef || expectedRevision !== (op.revision - (op.state === "completed" ? 2 : 1))) conflict();
      return;
    }
    if (op.state !== "review" || op.revision !== expectedRevision ||
        db.prepare("SELECT 1 FROM cc_events WHERE sourceEventId=? AND type='accepted'").get(approvalId)) conflict();
    const review: Preview = JSON.parse(op.payload);
    if (review.previewId !== previewId || review.operationId !== id || review.proposalId !== op.proposalId ||
        review.amountCents !== op.amountCents || walletAllocationFingerprint(review) !== review.reviewedTermsFingerprint) conflict();
    const status = project(op, context, access);
    if (status.state === "expired") throw new CommandRejection(410, "expired", "Review expired. Check the latest figures.");
    if (access.activeExecutor !== true || access.lockdownClear !== true || access.enabled !== true || fleetPaused() ||
        review.authorityRevision !== policy(access) || !localCommandsEnabled()) refuse();
    if (status.state === "conflict") {
      throw new CommandRejection(409, "conflict", "Your balance or recipient has changed. Nothing was allocated from this proposal.");
    }
    if (!status.canConfirm) refuse();
    const intent: WalletAllocationIntent = { ...review, ownerRef: access.ownerRef, sessionRef: access.sessionRef,
      confirmedAt: Date.now(), approvalId };
    record(db, op, access.ownerRef, "accepted", intent, approvalId);
    return savedIntent(load(db, id, access));
  }).immediate());
}

function outcome(intent: WalletAllocationIntent, state: "completed" | "conflict") {
  withConversationAgent(chief, db => db.transaction(() => {
    const op = load(db, intent.operationId, intent);
    if (op.state !== "accepted" || savedIntent(op).approvalId !== intent.approvalId) return;
    record(db, op, chief, state, state === "completed" ? { receiptRef: intent.operationId } : {});
  }).immediate());
}

function confirm(id: string, body: unknown, context: AllocationContext) {
  const data = input(body, ["expectedRevision", "previewId", "approvalId"]);
  const approvalId = conversationIdentifier(data.approvalId);
  const previewId = conversationIdentifier(data.previewId);
  if (owner(context).activeExecutor !== true) refuse();
  const runtime = context.authority;
  if (!runtime?.withExecutor) refuse();
  return runtime.withExecutor(() => {
    const intent = accept(id, context, approvalId, previewId, data.expectedRevision as number);
    // A concurrent or interrupted acceptance can only reconcile. Absence never grants another dispatch.
    if (intent) {
      try {
        allocateReviewedWallet(intent, () => currentAuthority(id, context));
      } catch (error) {
        if (error instanceof WalletAllocationError && error.code !== "unconfirmed" &&
            recoverWalletAllocation(intent).status === "absent") {
          outcome(intent, "conflict");
          throw new CommandRejection(error.code === "expired" ? 410 : error.code === "forbidden" ? 403 : 409,
            error.code, error.message);
        }
        // A failed acknowledgement or lost approval is not evidence that Pay rolled back.
        return allocationStatus(id, context);
      }
      outcome(intent, "completed");
    }
    return allocationStatus(id, context);
  });
}
