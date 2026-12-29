import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { CommandRejection, localCommandsEnabled } from "./command-records.js";
import { readConversationAgent, withConversationAgent } from "./conversation-records.js";
import { recoverWalletAllocation, walletAllocationFingerprint, walletAllocationSnapshot } from "../dashboard/pay-wallet.js";
import { validReview, type WalletAllocationIntent, type WalletAllocationReview } from "../dashboard/pay-wallet-review.js";

const chief = "chief-of-staff";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const decisionsEnabled = () => process.env.ARCHIPELAGO_COMMAND_CENTRE_DECISIONS === "1";
export type FundingObligation = {
  ownerRef: string;
  businessId: string | null;
  beneficiaryId: string;
  commitmentId: string;
};
type Observation = FundingObligation & {
  operationId: string;
  sourceEventId: string;
  sourceSequence?: number;
  observedAt: number;
  shortfallCents: number;
  termsRevision: string;
};
type Evidence = {
  operationId: string; conversationId: string; observedAt: number; shortfallCents: number; termsRevision: string;
};
type Decision = {
  id: string; state: "open" | "declined" | "resolved"; revision: number; createdAt: number; updatedAt: number;
  canonicalArgs: string; reason: string | null;
};

type SavedReview = WalletAllocationReview & { reserveCents: number; reviewedTermsFingerprint: string };
type AllocationSourceEvent = {
  eventId: string; sequence: number; type: string; actorRef: string; at: number; eventRevision: number; payload: string;
  operationId: string; operationType: string; sourceState: string; sourceRevision: number; proposalId: string | null;
  sourceOwner: string | null; amountCents: number; receiptRef: string | null; turnKind: string; turnScope: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function allocationSourceEvent(db: Database.Database, operationId: string, eventId: string, sequence?: number) {
  const sql = `
    SELECT e.eventId,e.sequence,e.type,e.actorRef,e.at,e.revision AS eventRevision,e.payload,
      o.id AS operationId,o.type AS operationType,o.state AS sourceState,o.revision AS sourceRevision,o.proposalId,
      json_extract(o.canonicalArgs,'$.ownerRef') AS sourceOwner,json_extract(o.canonicalArgs,'$.amountCents') AS amountCents,o.receiptRef,
      t.kind AS turnKind,json_extract(t.request,'$.scope') AS turnScope
    FROM cc_events e JOIN cc_operations o ON o.id=e.operationId JOIN cc_turns t ON t.id=o.turnId
    WHERE e.operationId=? AND e.eventId=?`;
  if (sequence === undefined) return db.prepare<[string, string], AllocationSourceEvent>(sql).get(operationId, eventId);
  return db.prepare<[string, string, number], AllocationSourceEvent>(sql + " AND e.sequence=?").get(operationId, eventId, sequence);
}

function validAllocationSourceEvent(source: AllocationSourceEvent | undefined, ownerRef: string, proposalId: string,
  observedAt: number, requireCurrent: boolean) {
  if (!source || !Number.isSafeInteger(source.sequence) || source.sequence < 1 || source.eventRevision !== source.sequence ||
      source.operationType !== "wallet_allocation" || source.proposalId !== proposalId || source.sourceOwner !== ownerRef ||
      !Number.isSafeInteger(source.amountCents) || source.amountCents <= 0 || source.at !== observedAt ||
      !["proposal", "compound"].includes(source.turnKind) || source.turnScope !== JSON.stringify({ kind: "portfolio" }) ||
      source.actorRef !== (source.type === "completed" ? chief : ownerRef)) return false;
  return !requireCurrent || source.sourceState === source.type && source.sourceRevision === source.sequence;
}

function validAffordablePreviewSource(db: Database.Database, source: AllocationSourceEvent | undefined, ownerRef: string,
  proposalId: string, observedAt: number, requireCurrent: boolean) {
  if (!validAllocationSourceEvent(source, ownerRef, proposalId, observedAt, requireCurrent) || source?.type !== "review") return false;
  let review: SavedReview;
  try { review = JSON.parse(source.payload) as SavedReview; } catch { return false; }
  if (!validAffordablePreview(review, source.operationId, proposalId, source.amountCents, observedAt)) return false;
  if (!requireCurrent) return true;
  try {
    const wallet = walletAllocationSnapshot();
    return Date.now() >= review.issuedAt && Date.now() < review.expiresAt &&
      wallet.walletVersion === review.walletVersion && wallet.budgetRevision === review.budgetRevision &&
      wallet.recipientName === review.recipientName && wallet.walletCents === review.before.walletCents &&
      wallet.seedCents === review.seedCents;
  } catch { return false; }
}

function validAffordablePreview(value: unknown, operationId: string, proposalId: string, amountCents: number, at: number) {
  try {
    const review = value as SavedReview;
    return !!review && uuid.test(review.operationId) && uuid.test(review.proposalId) && uuid.test(review.previewId) &&
      review.operationId === operationId && review.proposalId === proposalId && review.amountCents === amountCents &&
      review.scope?.kind === "portfolio" && Object.keys(review.scope).length === 1 && review.recipientId === chief && review.currency === "AUD" &&
      Number.isSafeInteger(review.reserveCents) && review.reserveCents >= 0 &&
      Number.isSafeInteger(review.seedCents) && review.seedCents >= 0 && Number.isSafeInteger(review.amountCents) && review.amountCents > 0 &&
      Number.isSafeInteger(review.before?.walletCents) && review.before.walletCents >= amountCents &&
      Number.isSafeInteger(review.before.budgetCents) && review.before.budgetCents === review.seedCents &&
      Number.isSafeInteger(review.after?.walletCents) && review.after.walletCents === review.before.walletCents - amountCents &&
      Number.isSafeInteger(review.after.budgetCents) && review.after.budgetCents === review.seedCents + amountCents &&
      Number.isSafeInteger(review.issuedAt) &&
      Number.isSafeInteger(review.expiresAt) && review.issuedAt <= at && at < review.expiresAt &&
      [review.walletVersion, review.budgetRevision, review.authorityRevision, review.recipientName]
        .every(value => typeof value === "string" && value.length > 0 && value.trim() === value) &&
      review.reviewedTermsFingerprint === walletAllocationFingerprint(review);
  } catch { return false; }
}

function validCompletedAllocation(db: Database.Database, operationId: string, ownerRef: string, proposalId: string,
  amountCents: number, sourcePayload: unknown, receiptRef: string | null) {
  try {
    const payload = sourcePayload as { receiptRef?: string };
    if (payload?.receiptRef !== operationId || receiptRef !== operationId) return false;
    const accepted = db.prepare<[string], { payload: string; actorRef: string; sequence: number; revision: number; sourceEventId: string | null }>(
      "SELECT payload,actorRef,sequence,revision,sourceEventId FROM cc_events WHERE operationId=? AND type='accepted' ORDER BY sequence DESC LIMIT 1").get(operationId);
    if (!accepted) return false;
    const intent = JSON.parse(accepted.payload) as WalletAllocationIntent;
    return accepted.actorRef === ownerRef && accepted.sequence === accepted.revision && accepted.sourceEventId === intent.approvalId &&
      Number.isSafeInteger(accepted.sequence) && intent.operationId === operationId && intent.ownerRef === ownerRef && intent.proposalId === proposalId &&
      intent.amountCents === amountCents && validReview(intent) &&
      intent.reviewedTermsFingerprint === walletAllocationFingerprint(intent) &&
      recoverWalletAllocation(intent).status === "committed";
  } catch { return false; }
}

// The Chief database is the workspace boundary. A conversation, a price or an
// observation is not the identity of the obligation.
function keyOf({ ownerRef, businessId, beneficiaryId, commitmentId }: FundingObligation) {
  return digest([ownerRef, businessId, "funding_gap", beneficiaryId, commitmentId]);
}

function summary(row: Decision) {
  const args: Observation & { allocationChat?: string; orderingConflict?: boolean } =
    JSON.parse(row.canonicalArgs);
  const { businessId, beneficiaryId, commitmentId, shortfallCents, observedAt, allocationChat } = args;
  const value = "A$" + (shortfallCents / 100).toLocaleString("en-AU", { minimumFractionDigits: shortfallCents % 100 ? 2 : 0 });
  return {
    id: row.id, revision: row.revision, state: row.state, held: row.state !== "resolved", unresolvedAt: row.createdAt, observedAt,
    businessId, beneficiaryId, commitmentId, shortfallCents, reason: row.reason,
    evidenceStatus: args.orderingConflict ? "ambiguous" as const : args.sourceSequence === undefined ? "incomplete" as const : "verified" as const,
    impactCode: "authority" as const, reviewPath: "/inbox?group=funding&review=" + row.id,
    title: "Funding gap · " + value, allocationChat,
    action: allocationChat ? "Owner wallet · Operating budget" : [businessId ?? "Portfolio", beneficiaryId, commitmentId].join(" · "),
  };
}

// Called by the owning review writer with a verified source event, never from
// a browser body, a model response, a simulation or a status read.
export function recordFundingObservation(input: Observation) {
  return withConversationAgent(chief, db => db.transaction(() => observeFunding(db, input)).immediate());
}

export function observeFunding(db: Database.Database, input: Observation) {
  const { ownerRef, businessId, beneficiaryId, commitmentId, operationId, observedAt, sourceEventId, shortfallCents, termsRevision } = input;
  const now = Date.now();
  if (!db.inTransaction || !decisionsEnabled() || !localCommandsEnabled() || !Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > now ||
      !Number.isSafeInteger(shortfallCents) || shortfallCents <= 0 ||
      ![ownerRef, businessId ?? "portfolio", beneficiaryId, commitmentId, sourceEventId, termsRevision]
        .every(value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 256)) {
    throw Error("Invalid funding observation.");
  }
  const turn = db.prepare<[string], { id: string; conversationId: string; scope: string; type: string; sourceOwner: string | null; proposalId: string | null }>(`
    SELECT t.id,t.conversationId,json_extract(t.request,'$.scope') AS scope,o.type,o.proposalId,
      json_extract(o.canonicalArgs,'$.ownerRef') AS sourceOwner
    FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId WHERE o.id=? AND o.type!='funding_decision'`).get(operationId);
  if (!turn) throw Error("Missing funding source.");
  if (turn.sourceOwner && turn.sourceOwner !== ownerRef) throw Error("Funding owner changed.");
  const allocationChat = turn.type === "wallet_allocation" ? turn.conversationId : undefined;
  if (allocationChat && (turn.proposalId !== commitmentId || businessId !== null || beneficiaryId !== chief)) {
    throw Error("Funding proposal changed.");
  }
  const scope = JSON.parse(turn.scope);
  if (scope.kind !== "portfolio" && (scope.kind !== "business" || scope.businessId !== businessId)) throw Error("Funding scope changed.");
  if (input.sourceSequence !== undefined) {
    if (!Number.isSafeInteger(input.sourceSequence) || input.sourceSequence < 1) throw Error("Invalid funding source revision.");
    const source = allocationSourceEvent(db, operationId, sourceEventId, input.sourceSequence);
    const sourcePayload = source && JSON.parse(source.payload) as { walletCents?: number; shortfallCents?: number };
    if (!validAllocationSourceEvent(source, ownerRef, commitmentId, observedAt, false) || source?.type !== "shortfall" ||
        businessId !== null || beneficiaryId !== chief || !sourcePayload ||
        !Number.isSafeInteger(sourcePayload.walletCents) || sourcePayload.walletCents! < 0 ||
        sourcePayload.shortfallCents !== shortfallCents || sourcePayload.walletCents! + shortfallCents !== source?.amountCents ||
        termsRevision !== digest([operationId, source?.amountCents, sourcePayload.walletCents])) {
      throw Error("Missing funding source revision.");
    }
  }
  const key = keyOf(input);
  const latest = latestDecision(db, key);
  const payload = JSON.stringify({ operationId, conversationId: turn.conversationId, observedAt, shortfallCents, termsRevision, sourceSequence: input.sourceSequence });
  const event = digest([key, sourceEventId]);
  const prior = db.prepare<[string], { operationId: string; payload: string }>(
    "SELECT operationId,payload FROM cc_events WHERE type IN ('funding_observed','funding_ordering_conflict') AND sourceEventId=?").get(event);
  if (prior) {
    if (prior.payload !== payload) throw Error("Conflicting funding evidence.");
    return prior.operationId;
  }
  if (input.sourceSequence !== undefined) {
    const currentSource = db.prepare<[string], { state: string; revision: number }>(
      "SELECT state,revision FROM cc_operations WHERE id=?").get(operationId);
    if (!currentSource || currentSource.state !== "shortfall" || currentSource.revision !== input.sourceSequence) {
      throw Error("Funding source revision is no longer current.");
    }
  }
  // Stale evidence cannot erase a correction or restart a closed episode.
  const latestArgs = latest ? JSON.parse(latest.canonicalArgs) as Observation & { orderingConflict?: boolean } : undefined;
  if (latest && latestArgs && observedAt === latestArgs.observedAt && latest.state !== "resolved") {
    if (input.sourceSequence !== undefined && latestArgs.sourceSequence !== undefined && operationId === latestArgs.operationId) {
      if (input.sourceSequence < latestArgs.sourceSequence) return latest.id;
      if (input.sourceSequence === latestArgs.sourceSequence &&
          shortfallCents === latestArgs.shortfallCents && termsRevision === latestArgs.termsRevision) return latest.id;
      if (input.sourceSequence === latestArgs.sourceSequence) {
        return markOrderingConflict(db, latest, event, payload, now,
          "Equal-time funding evidence conflicts at the same source revision. The existing result remains held for review.");
      }
    } else if (shortfallCents === latestArgs.shortfallCents && termsRevision === latestArgs.termsRevision && operationId === latestArgs.operationId) {
      return latest.id;
    } else {
      return markOrderingConflict(db, latest, event, payload, now,
        "Equal-time funding evidence has no comparable durable source revision. The existing result remains held for review.");
    }
  }
  if (latest?.state === "resolved" && latestArgs && observedAt <= latest.updatedAt) {
    if (observedAt < latest.updatedAt) return latest.id;
    if (input.sourceSequence !== undefined && latestArgs.sourceSequence !== undefined && operationId === latestArgs.operationId &&
        input.sourceSequence > latestArgs.sourceSequence) {
      // The durable source event is newer than the event that resolved the prior episode.
    } else if (input.sourceSequence !== undefined && latestArgs.sourceSequence !== undefined && operationId === latestArgs.operationId &&
        input.sourceSequence < latestArgs.sourceSequence) {
      return latest.id;
    } else {
      return markOrderingConflict(db, latest, event, payload, now,
        "Equal-time funding evidence cannot be ordered against the recorded recovery. The commitment remains held for review.");
    }
  }
  if (latest && latest.state !== "resolved" && observedAt < latestArgs!.observedAt) return latest.id;
  const current = latest?.state === "resolved" ? undefined : latest;
  const id = current?.id ?? randomUUID();
  const revision = (current?.revision ?? 0) + 1;
  const args = JSON.stringify({ ownerRef, businessId, beneficiaryId, commitmentId, operationId, observedAt, shortfallCents, termsRevision,
    sourceSequence: input.sourceSequence, allocationChat, orderingConflict: false });
  if (current) {
    db.prepare("UPDATE cc_operations SET revision=?,updatedAt=?,canonicalArgs=?,reason=CASE WHEN state='open' THEN NULL ELSE reason END WHERE id=?")
      .run(revision, now, args, id);
  } else {
    db.prepare(`INSERT INTO cc_operations(id,turnId,ordinal,type,canonicalArgs,state,revision,createdAt,updatedAt,decisionKey)
      SELECT ?,?,max(ordinal)+1,'funding_decision',?,'open',1,?,?,? FROM cc_operations WHERE turnId=?`)
      .run(id, turn.id, args, now, now, key, turn.id);
  }
  db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload,sourceEventId)
    VALUES (?,?,?,'funding_observed','chief-of-staff',?,?,?,?)`).run(randomUUID(), id, revision, now, revision, payload, event);
  return id;
}

function markOrderingConflict(db: Database.Database, row: Decision, sourceEventId: string, payload: string, at: number, reason: string) {
  const revision = row.revision + 1;
  const args = { ...JSON.parse(row.canonicalArgs), orderingConflict: true };
  db.prepare("UPDATE cc_operations SET state=CASE WHEN state='resolved' THEN 'open' ELSE state END,revision=?,updatedAt=?,canonicalArgs=?,reason=? WHERE id=?")
    .run(revision, at, JSON.stringify(args), reason, row.id);
  db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload,sourceEventId)
    VALUES (?,?,?,'funding_ordering_conflict','chief-of-staff',?,?,?,?)`)
    .run(randomUUID(), row.id, revision, at, revision, payload, sourceEventId);
  return row.id;
}

const owned = "o.type='funding_decision' AND json_extract(o.canonicalArgs,'$.ownerRef')=?";
export function fundingDecisions(owner: string | undefined, history = false) {
  if (!owner) return [];
  return readConversationAgent(chief, db => db.prepare<[string], Decision>(`
    SELECT o.* FROM cc_operations o WHERE ${owned} ${history ? "" : "AND o.state='open'"} ORDER BY o.rowid DESC`).all(owner).map(summary));
}

export function fundingDetail(owner: string, id: string) {
  return readConversationAgent(chief, db => {
    const row = db.prepare<[string, string], Decision>(`SELECT o.* FROM cc_operations o WHERE ${owned} AND o.id=?`).get(owner, id);
    if (!row) return;
    const evidence = db.prepare<[string], { payload: string; turnId: string }>(`
      SELECT e.payload,source.turnId FROM cc_events e
      JOIN cc_operations source ON source.id=json_extract(e.payload,'$.operationId')
      JOIN cc_turns t ON t.id=source.turnId AND t.conversationId=json_extract(e.payload,'$.conversationId')
      WHERE e.operationId=? AND e.type IN ('funding_observed','funding_ordering_conflict') ORDER BY e.sequence DESC LIMIT 20`).all(id)
      .map(item => {
        const { operationId, conversationId, observedAt, shortfallCents, termsRevision } = JSON.parse(item.payload) as Evidence;
        return { operationId, conversationId, observedAt, shortfallCents, termsRevision, turnId: item.turnId };
      });
    return { ...summary(row), evidence };
  });
}

// One link per decision in the displayed page, beside the most recent
// matching turn. Never replace the original dated answer with today's figures.
export function linkFundingDecisions(owner: string | undefined, messages: { id: string }[]) {
  if (!owner || !messages.length) return;
  readConversationAgent(chief, db => {
    const rows = db.prepare<[string, string], Decision & { turnId: string }>(`
      SELECT o.*,source.turnId FROM cc_operations o JOIN cc_events e ON e.operationId=o.id
      JOIN cc_operations source ON source.id=json_extract(e.payload,'$.operationId')
      WHERE ${owned} AND e.type IN ('funding_observed','funding_ordering_conflict') AND source.turnId IN (SELECT value FROM json_each(?))`)
      .all(owner, JSON.stringify(messages.map(item => item.id)));
    const linked = new Set<string>();
    for (const message of [...messages].reverse()) {
      const funding = rows.filter(row => row.turnId === message.id && !linked.has(row.id) && linked.add(row.id)).map(summary);
      if (funding.length) Object.assign(message, { funding });
    }
  });
}

function closeReview(db: Database.Database, row: Decision, state: "declined" | "resolved",
  reason: string, actor: string, sourceEventId: string, at: number, sourceOperationId?: string, sourceSequence?: number) {
  const revision = row.revision + 1;
  const args = { ...JSON.parse(row.canonicalArgs), ...(sourceOperationId && { operationId: sourceOperationId }),
    ...(sourceSequence !== undefined && { sourceSequence }), orderingConflict: false };
  db.prepare("UPDATE cc_operations SET state=?,revision=?,updatedAt=?,canonicalArgs=?,reason=? WHERE id=?")
    .run(state, revision, at, JSON.stringify(args), reason, row.id);
  db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload,sourceEventId)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(randomUUID(), row.id, revision, state, actor, at, revision, JSON.stringify({ reason }), sourceEventId);
}

export function declineFunding(owner: string, id: string, body: unknown) {
  if (!body || typeof body !== "object" || Object.keys(body).length !== 2 ||
      !("expectedRevision" in body) || !Number.isSafeInteger(body.expectedRevision) ||
      !("cancellationId" in body) || typeof body.cancellationId !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.cancellationId)) {
    throw new CommandRejection(400, "invalid", "Use the current review.");
  }
  const { expectedRevision, cancellationId } = body;
  withConversationAgent(chief, db => db.transaction(() => {
    const row = db.prepare<[string, string], Decision>(`SELECT o.* FROM cc_operations o WHERE ${owned} AND o.id=?`).get(owner, id);
    if (!row) throw new CommandRejection(404, "absent", "Funding review unavailable.");
    if (db.prepare("SELECT 1 FROM cc_events WHERE operationId=? AND sourceEventId=? AND type='declined' AND revision=?+1")
      .get(id, cancellationId, expectedRevision)) return;
    if (!decisionsEnabled() || !localCommandsEnabled()) throw new CommandRejection(403, "disabled", "Funding reviews are read-only.");
    if (JSON.parse(row.canonicalArgs).allocationChat) {
      throw new CommandRejection(409, "proposal", "Cancel the original proposal in Chief.");
    }
    if (row.state !== "open" || row.revision !== expectedRevision) {
      throw new CommandRejection(409, "conflict", "This review has changed. Check the latest figures.");
    }
    closeReview(db, row, "declined", "You declined this request. The dependent work remains on hold.", owner, cancellationId, Date.now());
  }).immediate());
}

function latestDecision(db: Database.Database, key: string) {
  return db.prepare<[string], Decision>(`SELECT * FROM cc_operations WHERE type='funding_decision'
    AND decisionKey=? ORDER BY rowid DESC LIMIT 1`).get(key);
}

// An absent hold grants no authority. Each caller must still check the
// original prerequisites, current policy and the owning domain's limits.
export function fundingHold(db: Database.Database, obligation: FundingObligation) {
  const row = latestDecision(db, keyOf(obligation));
  return row && row.state !== "resolved" ? { id: row.id, revision: row.revision, state: row.state } : null;
}

type Recovery = FundingObligation & {
  decisionId: string; expectedRevision: number; observedAt: number; sourceEventId: string;
  sourceOperationId?: string; sourceSequence?: number;
  outcome: "funds_available";
};
const explanations = {
  funds_available: "The latest review found sufficient funds. Any allocation still requires separate confirmation.",
};

// Only the owning domain can establish recovery. No public HTTP resolution
// action, time-based release or implicit approval when the gap disappears.
export function resolveFunding(db: Database.Database, event: Recovery) {
  const row = latestDecision(db, keyOf(event));
  if (!db.inTransaction || !row || row.id !== event.decisionId ||
      !event.sourceEventId || !Object.hasOwn(explanations, event.outcome) ||
      !Number.isSafeInteger(event.observedAt) || event.observedAt > Date.now()) return false;
  const currentArgs = JSON.parse(row.canonicalArgs) as Observation & { orderingConflict?: boolean };
  const recoverySource = event.sourceOperationId
    ? allocationSourceEvent(db, event.sourceOperationId, event.sourceEventId, event.sourceSequence)
    : undefined;
  const sourceIdentityMatches = Boolean(recoverySource && ["review", "completed"].includes(recoverySource.type) &&
    currentArgs.operationId === event.sourceOperationId && event.businessId === null && event.beneficiaryId === chief &&
    validAllocationSourceEvent(recoverySource, event.ownerRef, event.commitmentId, event.observedAt, false));
  const sourceMatches = Boolean(Number.isSafeInteger(event.sourceSequence) && event.sourceSequence! > 0 &&
    recoverySource?.sequence === event.sourceSequence && sourceIdentityMatches && recoverySource &&
    validAllocationSourceEvent(recoverySource, event.ownerRef, event.commitmentId, event.observedAt, row.state !== "resolved") &&
    (recoverySource.type === "review"
      ? validAffordablePreviewSource(db, recoverySource, event.ownerRef, event.commitmentId, event.observedAt, row.state !== "resolved")
      : validCompletedAllocation(db, event.sourceOperationId!, event.ownerRef, event.commitmentId,
        recoverySource.amountCents, JSON.parse(recoverySource.payload), recoverySource.receiptRef)));
  if (row.state === "resolved") {
    const prior = db.prepare<[string, string, string], { at: number; payload: string }>(
      "SELECT at,payload FROM cc_events WHERE operationId=? AND type='resolved' AND sourceEventId IN (?,?) ORDER BY sequence DESC LIMIT 1")
      .get(row.id, event.sourceEventId, digest(["recovery", event.sourceEventId]));
    return Boolean(sourceMatches && prior && prior.at === event.observedAt && event.expectedRevision + 1 === row.revision &&
      currentArgs.operationId === event.sourceOperationId && currentArgs.sourceSequence === event.sourceSequence &&
      prior.payload === JSON.stringify({ reason: explanations[event.outcome] }));
  }
  if (row.revision !== event.expectedRevision) return false;
  if (!sourceMatches) {
    if (event.observedAt < currentArgs.observedAt) return false;
    if (sourceIdentityMatches) {
      markOrderingConflict(db, row, digest(["recovery", event.sourceEventId]), JSON.stringify({
        observedAt: event.observedAt, sourceSequence: event.sourceSequence, sourceOperationId: event.sourceOperationId,
      }), Date.now(), "Recovery evidence is not backed by a valid preview or committed receipt. The commitment remains held.");
    }
    return false;
  }
  if (recoverySource!.sourceState !== recoverySource!.type || recoverySource!.sourceRevision !== event.sourceSequence) {
    if (event.observedAt >= currentArgs.observedAt) {
      markOrderingConflict(db, row, digest(["recovery", event.sourceEventId]), JSON.stringify({
        observedAt: event.observedAt, sourceSequence: event.sourceSequence, sourceOperationId: event.sourceOperationId,
      }), Date.now(), "Recovery source is no longer the current confirmed revision. The commitment remains held.");
    }
    return false;
  }
  if (event.observedAt < currentArgs.observedAt) return false;
  if (event.observedAt === currentArgs.observedAt) {
    if (currentArgs.operationId !== event.sourceOperationId || currentArgs.sourceSequence === undefined ||
        event.sourceSequence! <= currentArgs.sourceSequence) {
      markOrderingConflict(db, row, digest(["recovery", event.sourceEventId]), JSON.stringify({
        observedAt: event.observedAt, sourceSequence: event.sourceSequence, sourceOperationId: event.sourceOperationId,
      }), Date.now(), "Recovery evidence has no newer comparable source revision. The commitment remains held.");
      return false;
    }
  }
  closeReview(db, row, "resolved", explanations[event.outcome], chief, digest(["recovery", event.sourceEventId]), event.observedAt,
    event.sourceOperationId, event.sourceSequence);
  return true;
}

// #488 calls this immediately after appending its event, in the same Chief
// transaction. Read only what the authority-checked allocation writer saved.
// A shortfall is not a preview. A newly affordable preview is not a receipt.
export function syncAllocationDecision(db: Database.Database, operationId: string) {
  if (!db.inTransaction) throw Error("Funding updates require the allocation transaction.");
  const event = db.prepare<[string], {
    state: string; proposalId: string; canonicalArgs: string; eventId: string; sequence: number; at: number; payload: string;
  }>(`SELECT o.state,o.proposalId,o.canonicalArgs,e.eventId,e.at,e.payload
      ,e.sequence
    FROM cc_operations o JOIN cc_events e ON e.operationId=o.id AND e.sequence=o.revision
    WHERE o.type='wallet_allocation' AND o.id=? AND e.type=o.state
      AND o.state IN ('shortfall','review','cancelled')`).get(operationId);
  if (!event) return;
  const { ownerRef, amountCents } = JSON.parse(event.canonicalArgs);
  const obligation = { ownerRef, businessId: null, beneficiaryId: chief, commitmentId: event.proposalId };
  const source = allocationSourceEvent(db, operationId, event.eventId, event.sequence);
  if (!source || source.type !== event.state || !validAllocationSourceEvent(source, ownerRef, event.proposalId, event.at, true)) {
    const row = latestDecision(db, keyOf(obligation));
    if (row?.state === "open" && event.at >= (JSON.parse(row.canonicalArgs) as Observation).observedAt) {
      markOrderingConflict(db, row, digest(["source", event.eventId]), event.payload, Date.now(),
        "The saved funding source event does not match the current authenticated allocation revision. The commitment remains held.");
    }
    return;
  }
  if (event.state === "shortfall") {
    if (!decisionsEnabled() || !localCommandsEnabled()) return;
    const { shortfallCents, walletCents } = JSON.parse(event.payload);
    if (!Number.isSafeInteger(walletCents) || walletCents < 0 || walletCents + shortfallCents !== amountCents) {
      throw Error("Invalid allocation shortfall.");
    }
    observeFunding(db, { ...obligation, operationId, sourceEventId: event.eventId, observedAt: event.at,
      sourceSequence: event.sequence, shortfallCents, termsRevision: digest([operationId, amountCents, walletCents]) });
    return;
  }
  const row = latestDecision(db, keyOf(obligation));
  if (row?.state !== "open") return;
  const prior = JSON.parse(row.canonicalArgs) as Observation;
  if (prior.operationId !== operationId || event.at < prior.observedAt ||
      (prior.sourceSequence !== undefined && event.sequence <= prior.sourceSequence) ||
      (event.at === prior.observedAt && prior.sourceSequence === undefined)) {
    markOrderingConflict(db, row, digest(["source", event.eventId]), event.payload, Date.now(),
      "Equal-time funding evidence has no newer comparable source revision. The commitment remains held.");
    return;
  }
  // Even equal millisecond timestamps are ordered by the authenticated
  // proposal's event sequence. Cancellation remains available on rollback.
  if (event.state === "cancelled") {
    closeReview(db, row, "declined", "You cancelled the original allocation proposal.", ownerRef, event.eventId, event.at, operationId, event.sequence);
  } else {
    if (!validAffordablePreviewSource(db, source, ownerRef, event.proposalId, event.at, true) || source.amountCents !== amountCents) {
      markOrderingConflict(db, row, digest(["review", event.eventId]), event.payload, Date.now(),
        "The saved funding review does not prove an affordable current preview. The commitment remains held.");
      return;
    }
    closeReview(db, row, "resolved", explanations.funds_available, chief, event.eventId, event.at, operationId, event.sequence);
  }
}
