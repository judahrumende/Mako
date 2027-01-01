import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { CommandRejection, localCommandsEnabled } from "./command-records.js";
import { readConversationAgent, withConversationAgent } from "./conversation-records.js";
import { projectOwnerDecisions } from "../owner-decision-projection.js";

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

// The Chief database is the workspace boundary. A conversation, a price or an
// observation is not the identity of the obligation.
function keyOf({ ownerRef, businessId, beneficiaryId, commitmentId }: FundingObligation) {
  return digest([ownerRef, businessId, "funding_gap", beneficiaryId, commitmentId]);
}

function summary(row: Decision) {
  const { ownerRef, businessId, beneficiaryId, commitmentId, shortfallCents, observedAt, allocationChat }:
    Observation & { allocationChat?: string } = JSON.parse(row.canonicalArgs);
  const value = "A$" + (shortfallCents / 100).toLocaleString("en-AU", { minimumFractionDigits: shortfallCents % 100 ? 2 : 0 });
  const reviewPath = "/inbox?group=funding&review=" + row.id;
  const verifiedAt = row.state === "resolved" ? row.updatedAt : observedAt;
  const ownerDecision = projectOwnerDecisions([{
    sourceId: row.id, cause: "funding-gap",
    scope: JSON.stringify([ownerRef, businessId, beneficiaryId, commitmentId]), kind: "funding",
    verifiedAt,
    affected: [
      ...(businessId ? [{ kind: "business", id: businessId }] : []),
      { kind: "beneficiary", id: beneficiaryId }, { kind: "commitment", id: commitmentId },
    ],
    risk: row.state === "resolved" ? `Funding gap · ${value}. Current domain evidence recorded recovery; no allocation is approved.`
      : `Funding gap · ${value}. Dependent work remains held.`,
    reservation: "Reservation details are not present in this decision record.",
    authority: allocationChat ? "Allocation still needs its separate existing confirmation." : "Review is limited to this funding obligation.",
    reconciliation: row.reason ?? "No funding recovery has been recorded.",
    action: { label: "Review funding", href: reviewPath },
  }])[0]!;
  return {
    id: row.id, revision: row.revision, state: row.state, held: row.state !== "resolved", unresolvedAt: row.createdAt, observedAt,
    businessId, beneficiaryId, commitmentId, shortfallCents, reason: row.reason,
    impactCode: "authority" as const, reviewPath,
    ownerDecision: {
      ...ownerDecision, groupId: ownerDecision.id, scope: { businessId, beneficiaryId, commitmentId },
    },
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
  const key = keyOf(input);
  const latest = latestDecision(db, key);
  const payload = JSON.stringify({ operationId, conversationId: turn.conversationId, observedAt, shortfallCents, termsRevision });
  const event = digest([key, sourceEventId]);
  const prior = db.prepare<[string], { operationId: string; payload: string }>(
    "SELECT operationId,payload FROM cc_events WHERE type='funding_observed' AND sourceEventId=?").get(event);
  if (prior) {
    if (prior.payload !== payload) throw Error("Conflicting funding evidence.");
    return prior.operationId;
  }
  // Stale evidence cannot erase a correction or restart a closed episode.
  if (latest && (latest.state === "resolved" ? observedAt <= latest.updatedAt :
      observedAt < JSON.parse(latest.canonicalArgs).observedAt)) return latest.id;
  const current = latest?.state === "resolved" ? undefined : latest;
  const id = current?.id ?? randomUUID();
  const revision = (current?.revision ?? 0) + 1;
  const args = JSON.stringify({ ownerRef, businessId, beneficiaryId, commitmentId, observedAt, shortfallCents, termsRevision, allocationChat });
  if (current) {
    db.prepare("UPDATE cc_operations SET revision=?,updatedAt=?,canonicalArgs=? WHERE id=?").run(revision, now, args, id);
  } else {
    db.prepare(`INSERT INTO cc_operations(id,turnId,ordinal,type,canonicalArgs,state,revision,createdAt,updatedAt,decisionKey)
      SELECT ?,?,max(ordinal)+1,'funding_decision',?,'open',1,?,?,? FROM cc_operations WHERE turnId=?`)
      .run(id, turn.id, args, now, now, key, turn.id);
  }
  db.prepare(`INSERT INTO cc_events(eventId,operationId,sequence,type,actorRef,at,revision,payload,sourceEventId)
    VALUES (?,?,?,'funding_observed','chief-of-staff',?,?,?,?)`).run(randomUUID(), id, revision, now, revision, payload, event);
  return id;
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
      WHERE e.operationId=? AND e.type='funding_observed' ORDER BY e.sequence DESC LIMIT 20`).all(id)
      .map(item => ({ ...JSON.parse(item.payload) as Evidence, turnId: item.turnId }));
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
      WHERE ${owned} AND e.type='funding_observed' AND source.turnId IN (SELECT value FROM json_each(?))`)
      .all(owner, JSON.stringify(messages.map(item => item.id)));
    const linked = new Set<string>();
    for (const message of [...messages].reverse()) {
      const funding = rows.filter(row => row.turnId === message.id && !linked.has(row.id) && linked.add(row.id)).map(summary);
      if (funding.length) Object.assign(message, { funding });
    }
  });
}

function closeReview(db: Database.Database, row: Decision, state: "declined" | "resolved",
  reason: string, actor: string, sourceEventId: string, at: number) {
  const revision = row.revision + 1;
  db.prepare("UPDATE cc_operations SET state=?,revision=?,updatedAt=?,reason=? WHERE id=?")
    .run(state, revision, at, reason, row.id);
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
  outcome: "permitted_alternative" | "funds_available";
};
const explanations = {
  permitted_alternative: "A permitted alternative removed this funding gap.",
  funds_available: "The latest review found sufficient funds. Any allocation still requires separate confirmation.",
};

// Only the owning domain can establish recovery. No public HTTP resolution
// action, time-based release or implicit approval when the gap disappears.
export function resolveFunding(db: Database.Database, event: Recovery) {
  const row = latestDecision(db, keyOf(event));
  if (!db.inTransaction || !row || row.id !== event.decisionId || row.state === "resolved" ||
      row.revision !== event.expectedRevision || !event.sourceEventId || !Object.hasOwn(explanations, event.outcome) ||
      !Number.isSafeInteger(event.observedAt) || event.observedAt > Date.now() ||
      event.observedAt <= JSON.parse(row.canonicalArgs).observedAt) return false;
  closeReview(db, row, "resolved", explanations[event.outcome], chief, digest(["recovery", event.sourceEventId]), event.observedAt);
  return true;
}

// #488 calls this immediately after appending its event, in the same Chief
// transaction. Read only what the authority-checked allocation writer saved.
// A shortfall is not a preview. A newly affordable preview is not a receipt.
export function syncAllocationDecision(db: Database.Database, operationId: string) {
  if (!db.inTransaction) throw Error("Funding updates require the allocation transaction.");
  const event = db.prepare<[string], {
    state: string; proposalId: string; canonicalArgs: string; eventId: string; at: number; payload: string;
  }>(`SELECT o.state,o.proposalId,o.canonicalArgs,e.eventId,e.at,e.payload
    FROM cc_operations o JOIN cc_events e ON e.operationId=o.id AND e.sequence=o.revision
    WHERE o.type='wallet_allocation' AND o.id=? AND e.type=o.state
      AND o.state IN ('shortfall','review','cancelled')`).get(operationId);
  if (!event) return;
  const { ownerRef, amountCents } = JSON.parse(event.canonicalArgs);
  const obligation = { ownerRef, businessId: null, beneficiaryId: chief, commitmentId: event.proposalId };
  if (event.state === "shortfall") {
    if (!decisionsEnabled() || !localCommandsEnabled()) return;
    const { shortfallCents, walletCents } = JSON.parse(event.payload);
    if (!Number.isSafeInteger(walletCents) || walletCents < 0 || walletCents + shortfallCents !== amountCents) {
      throw Error("Invalid allocation shortfall.");
    }
    observeFunding(db, { ...obligation, operationId, sourceEventId: event.eventId, observedAt: event.at,
      shortfallCents, termsRevision: digest([operationId, amountCents, walletCents]) });
    return;
  }
  const row = latestDecision(db, keyOf(obligation));
  if (row?.state !== "open") return;
  // Even equal millisecond timestamps are ordered by the authenticated
  // proposal's event sequence. Cancellation remains available on rollback.
  if (event.state === "cancelled") {
    closeReview(db, row, "declined", "You cancelled the original allocation proposal.", ownerRef, event.eventId, event.at);
  } else {
    closeReview(db, row, "resolved", explanations.funds_available, chief, event.eventId, event.at);
  }
}
