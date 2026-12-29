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
    AND NOT EXISTS (WITH RECURSIVE linked(id,type,args,dependsOn,valid) AS (
      SELECT o.id,o.type,o.canonicalArgs,o.dependsOn,1 FROM cc_operations o WHERE o.turnId=t.id
      UNION
      SELECT ref.value,target.type,target.canonicalArgs,target.dependsOn,
        CASE WHEN target.id IS NOT NULL AND targetTurn.conversationId=t.conversationId
          AND json_extract(targetTurn.request,'$.scope')=json_extract(t.request,'$.scope') THEN 1 ELSE 0 END
      FROM linked source,json_each(source.dependsOn) ref
      LEFT JOIN cc_operations target ON target.id=ref.value
      LEFT JOIN cc_turns targetTurn ON targetTurn.id=target.turnId
    ) SELECT 1 FROM linked WHERE valid<>1 OR type IS NULL OR NOT cc_can_read(type,args))
    AND (COALESCE(${job} NOT LIKE '${reviewPrefix}%',1)
      OR EXISTS (SELECT 1 FROM cc_operations r WHERE r.id=substr(${job},${reviewPrefix.length + 1})
        AND r.jobId=${job} AND r.type='business_review' AND cc_can_read(r.type,r.canonicalArgs)))`;
}

export function visibleCommand(db: Database.Database, id: string, access?: CommandAccess) {
  const row = db.prepare<[string], { conversationId: string; scope: string }>(`
    SELECT conversationId,json_extract(request,'$.scope') scope FROM cc_turns WHERE id=?`).get(id);
  if (!row || !db.prepare(`SELECT 1 FROM cc_turns t WHERE t.id=? AND ${permittedTurn(db, access)}`).get(id)) return false;
  let scope: unknown;
  try { scope = JSON.parse(row.scope); } catch { return false; }
  const operations = db.prepare<[string], { id: string }>("SELECT id FROM cc_operations WHERE turnId=?").all(id);
  return visibleOperationReferences(db, operations.map(operation => operation.id), row.conversationId, scope, access);
}

// Validate every sibling and the full transitive dependency graph before a
// saved response can project requests, labels, Job IDs, or child state.
export function visibleOperationReferences(db: Database.Database, initial: readonly string[], conversationId: string,
  scope: unknown, access?: CommandAccess) {
  const lookup = db.prepare<[string, string, string], {
    id: string; type: string; canonicalArgs: string; dependsOn: string | null;
  }>(`SELECT o.id,o.type,o.canonicalArgs,o.dependsOn FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId
      WHERE o.id=? AND t.conversationId=? AND json_extract(t.request,'$.scope')=?`);
  const pending = [...initial];
  const checked = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (checked.has(id)) continue;
    checked.add(id);
    const row = lookup.get(id, conversationId, JSON.stringify(scope));
    if (!row || !canReadOperation(row.type, row.canonicalArgs, access)) return false;
    if (row.dependsOn) {
      let dependencies: unknown;
      try { dependencies = JSON.parse(row.dependsOn); } catch { return false; }
      if (!Array.isArray(dependencies) || dependencies.some(value => typeof value !== "string")) return false;
      pending.push(...dependencies as string[]);
    }
  }
  return true;
}

export function visibleHistory(db: Database.Database, access?: CommandAccess) {
  const permitted = permittedTurn(db, access);
  db.function("cc_title", (text: string) => conversationTitle(text));
  const commands = `(SELECT t.*,t.rowid AS rowid,t.rowid AS messageRow,o.id AS operationId
    FROM cc_turns t JOIN cc_operations o ON o.turnId=t.id AND o.ordinal=0 WHERE ${permitted})`;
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
  db.function("cc_can_read", (type: string, args: string) => Number(canReadOperation(type, args, access)));
  db.function("cc_review_reader", (args: string) => Number(Boolean(reviewReader(args, access))));
  return `(${ordinary} OR EXISTS (SELECT 1 FROM cc_operations o
    WHERE o.id=substr(agent_jobs.id,${reviewPrefix.length + 1}) AND o.jobId=agent_jobs.id
      AND o.type='business_review' AND cc_review_reader(o.canonicalArgs)
      AND NOT EXISTS (WITH RECURSIVE linked(id,type,args,dependsOn,conversationId,scope,valid) AS (
        SELECT o.id,o.type,o.canonicalArgs,o.dependsOn,t.conversationId,json_extract(t.request,'$.scope'),1
        FROM cc_operations o JOIN cc_turns t ON t.id=o.turnId WHERE o.id=substr(agent_jobs.id,${reviewPrefix.length + 1})
        UNION
        SELECT ref.value,target.type,target.canonicalArgs,target.dependsOn,source.conversationId,source.scope,
          CASE WHEN target.id IS NOT NULL AND targetTurn.conversationId=source.conversationId
            AND json_extract(targetTurn.request,'$.scope')=source.scope THEN 1 ELSE 0 END
        FROM linked source,json_each(source.dependsOn) ref
        LEFT JOIN cc_operations target ON target.id=ref.value
        LEFT JOIN cc_turns targetTurn ON targetTurn.id=target.turnId
      ) SELECT 1 FROM linked WHERE valid<>1 OR type IS NULL OR NOT cc_can_read(type,args))))`;
}
