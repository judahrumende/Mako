import type Database from "better-sqlite3";
import { chiefChatJobPrefix } from "../state/jobs.js";
import { conversationTitle } from "./work-sessions.js";
import type { IncomingMessage } from "node:http";
import type { ReviewAuthority } from "./command-execution.js";

export const reviewPrefix = chiefChatJobPrefix + "review-";

export type CommandAccess = {
  request: IncomingMessage;
  reviewAuthority?: ReviewAuthority;
  decisionOwner?: () => string | undefined;
};

// Read permission is independent of the executor lease, spending caps and
// rollout flags. Only a trusted runtime can authenticate the current request.
export function reviewReader(canonicalArgs: string, access?: CommandAccess): string | undefined {
  try {
    if (!access?.reviewAuthority) return;
    const { ownerRef, businessId } = JSON.parse(canonicalArgs);
    if (typeof ownerRef !== "string" || !ownerRef.trim() || typeof businessId !== "string" || !businessId.trim()) return;
    const authority = access.reviewAuthority;
    if (authority.owner(access.request) === ownerRef && authority.canRead(ownerRef, businessId) === true) return ownerRef;
  } catch { /* An unavailable session or malformed binding is private. */ }
}

function canReadOperation(type: string, canonicalArgs: string, access?: CommandAccess) {
  if (type === "business_review") return Boolean(reviewReader(canonicalArgs, access));
  if (type === "wallet_allocation") {
    try {
      const ownerRef = access?.decisionOwner?.();
      return Boolean(ownerRef && ownerRef === JSON.parse(canonicalArgs).ownerRef);
    } catch { return false; }
  }
  return true;
}

// The connection belongs to one read snapshot and is closed at the end of the
// request. Apply visibility inside SQL, before title matching, cursors or LIMIT.
function permittedTurn(db: Database.Database, access?: CommandAccess) {
  db.function("cc_can_read", (type: string, args: string) => Number(canReadOperation(type, args, access)));
  // Even a local status answer retains the referenced Job ID. Resolve that
  // reference against its original operation, including for pre-upgrade turns.
  const job = "json_extract(t.request,'$.scope.recordId')";
  return `EXISTS (SELECT 1 FROM cc_operations o WHERE o.turnId=t.id AND o.ordinal=0)
    AND NOT EXISTS (SELECT 1 FROM cc_operations o WHERE o.turnId=t.id AND NOT cc_can_read(o.type,o.canonicalArgs))
    AND (COALESCE(${job} NOT LIKE '${reviewPrefix}%',1)
      OR EXISTS (SELECT 1 FROM cc_operations r WHERE r.id=substr(${job},${reviewPrefix.length + 1})
        AND r.jobId=${job} AND r.type='business_review' AND cc_can_read(r.type,r.canonicalArgs)))`;
}

export function visibleCommand(db: Database.Database, id: string, access?: CommandAccess) {
  return Boolean(db.prepare(`SELECT 1 FROM cc_turns t WHERE t.id=? AND ${permittedTurn(db, access)}`).get(id));
}

export function visibleHistory(db: Database.Database, access?: CommandAccess) {
  const permitted = permittedTurn(db, access);
  db.function("cc_title", (text: string) => conversationTitle(text));
  const commands = `(SELECT t.rowid AS rowid,t.* FROM cc_turns t WHERE ${permitted})`;
  const conversations = `(SELECT c.id,c.archived,c.updatedAt,
    CASE WHEN EXISTS (SELECT 1 FROM cc_turns t WHERE t.conversationId=c.id AND NOT (${permitted})
      AND c.title=cc_title(json_extract(t.request,'$.text'))) THEN 'New chat' ELSE c.title END AS title
    FROM chief_conversations c WHERE
      NOT EXISTS (SELECT 1 FROM cc_turns t WHERE t.conversationId=c.id)
      OR EXISTS (SELECT 1 FROM chief_messages m WHERE m.conversationId=c.id)
      OR EXISTS (SELECT 1 FROM ${commands} v WHERE v.conversationId=c.id))`;
  return { commands, conversations };
}

// A review Job is another projection of the same restricted operation.
// Guard the Job row before projecting its title, evidence or conversation link.
export function visibleJobs(db: Database.Database, agentId: string, access?: CommandAccess) {
  if (agentId !== "chief-of-staff") return "1";
  const ordinary = `agent_jobs.id NOT LIKE '${reviewPrefix}%'`;
  if (!access?.reviewAuthority || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='cc_operations'").get()) return ordinary;
  db.function("cc_review_reader", (args: string) => Number(Boolean(reviewReader(args, access))));
  return `(${ordinary} OR EXISTS (SELECT 1 FROM cc_operations o
    WHERE o.id=substr(agent_jobs.id,${reviewPrefix.length + 1}) AND o.jobId=agent_jobs.id
      AND o.type='business_review' AND cc_review_reader(o.canonicalArgs)))`;
}
