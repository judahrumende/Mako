import type Database from "better-sqlite3";
import { MandateError, requireMandate } from "../operating-mandate.js";
import { connectivity } from "../state/connectivity.js";
import { OrdinaryMailAccessError, OrdinaryMailRejected, confirmOrdinaryMail, sendOrdinaryMail, sharedMailConnection } from "../sales-mail.js";
import { lastReadMessage, ownedMailDraft } from "../state/conversation-mail.js";
import type { FileWorkScope } from "../state/conversation-files.js";
import { beginOrdinarySend, finishOrdinaryAttempt, finishOrdinaryIntent, ordinaryIntentResult, OrdinarySendBlocked,
  ordinaryMessageId, priorOrdinaryIntent, reserveOrdinaryIntent } from "../state/ordinary-mail.js";
import { requireOrdinaryMailAuthority } from "./ordinary-mail-authority.js";
import type { ChildToolScope } from "./conversation-tools.js";

function draftReference(raw: string): string | null {
  if (raw.length > 500) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && Object.keys(value).length === 1 && "draftId" in value &&
      typeof value.draftId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.draftId)) return value.draftId;
  } catch {}
  return null;
}

export async function sendOrdinaryDraft({ db, scope, beforeEffect, raw, child }: {
  db: Database.Database; scope: FileWorkScope; beforeEffect: () => void; raw: string; child?: ChildToolScope;
}) {
  const draftId = draftReference(raw);
  const connection = sharedMailConnection();
  const attempt = beginOrdinarySend(scope, connection.email, draftId, child?.subagentId);
  const operationId = `send-${attempt}`;
  const intentResult = (intent: Parameters<typeof ordinaryIntentResult>[0]) => ({ ...ordinaryIntentResult(intent), operationId });
  let threadId: string | null = null;
  const blocked = (detail: string) => ({ ...finishOrdinaryAttempt(attempt, "blocked", detail, threadId), operationId });
  if (connectivity()) return blocked("Online work is paused. Check Home or Live.");
  if (!draftId) return blocked("Sending is not authorized without the exact local draftId; no recipient, subject or body overrides are allowed.");
  if (child && !child.draftIds.has(draftId) && !child.task.includes(draftId)) {
    return blocked("The exact draft was not prepared by this helper or explicitly assigned to it.");
  }
  const mailbox = connection.email;
  if (!connection.configured || !mailbox) return blocked("Gmail access is unavailable. Connect or reconnect Gmail in Connectors.");
  const draft = ownedMailDraft(db, scope, mailbox, draftId);
  if (!draft) return blocked("The requested draft is unavailable in this authorized conversation and mailbox.");
  threadId = draft.threadId;
  const prior = priorOrdinaryIntent(scope, mailbox, draft.id, attempt);
  if (prior) {
    if (prior.status !== "pending") return intentResult(prior);
    beforeEffect();
    try {
      const receipt = await confirmOrdinaryMail(prior);
      if (receipt) return intentResult(finishOrdinaryIntent(prior, receipt));
    } catch { /* No confirmation is not evidence of no send. */ }
    return intentResult(prior);
  }
  if (connection.state !== "connected") return blocked("Gmail access is not confirmed. Check access or reconnect Gmail in Connectors.");

  const anchor = threadId ? lastReadMessage(db, scope, mailbox, threadId) : undefined;
  if (threadId && (!anchor || anchor !== draft.anchor)) {
    return blocked("Read this Gmail thread in the current task and prepare the reply against its current message before sending.");
  }
  let intent: ReturnType<typeof reserveOrdinaryIntent> | undefined;
  try {
    requireOrdinaryMailAuthority(db, scope, mailbox, draft, undefined, child?.task);
    beforeEffect();
    const receipt = await sendOrdinaryMail({ ...draft, mailbox, anchor, threadId: threadId ?? undefined,
      messageId: ordinaryMessageId(draft.id) }, reply => {
      if (connectivity()) throw new OrdinarySendBlocked("Online work is paused. Check Home or Live.");
      const ownerTaskAt = requireOrdinaryMailAuthority(db, scope, mailbox, draft, reply, child?.task);
      if (!threadId) requireMandate("outboundContact");
      beforeEffect();
      intent = reserveOrdinaryIntent({ scope, mailbox, draft, ownerTaskAt, anchor: anchor ?? null, priorMessageIds: reply.priorMessageIds, attempt });
    });
    if (!intent) throw new Error("No recorded intent.");
    return intentResult(finishOrdinaryIntent(intent, receipt));
  } catch (error) {
    if (intent) {
      if (error instanceof OrdinaryMailRejected) return intentResult(finishOrdinaryIntent(intent, { failed: error.message }));
      return intentResult(intent);
    }
    if (error instanceof OrdinaryMailAccessError || error instanceof OrdinarySendBlocked || error instanceof MandateError) return blocked(error.message);
    return { ...finishOrdinaryAttempt(attempt, "failed", "Gmail send could not start. Check the connection and authorized work.", threadId), operationId };
  }
}
