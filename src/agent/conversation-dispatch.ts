import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "../local-config.js";
import { fleetPaused } from "../state/fleet-state.js";
import { JobStore, conversationJobPrefix } from "../state/jobs.js";
import { parseChiefModelSelection } from "../inference/chief-models.js";
import { hasConversationMessages, conversationJobId, withConversationAgent, type Message } from "../conversations/conversation-records.js";
import { conversationTurnRelation, dispatchableTurn, projectTurn, type TurnRow } from "../conversations/conversation-turns.js";
import { pendingReview, type ReviewAuthority } from "../conversations/command-execution.js";
import { work } from "./worker.js";

const chief = "chief-of-staff";

export function dispatchAgentMessage(agentId: string, authority?: ReviewAuthority): Promise<boolean> | undefined {
  if (fleetPaused()) return undefined;
  // A missing job is a legacy pending message. Its saved prompt and message ID are still authoritative.
  const db = new Database(stateFile(agentDirectory(agentId)), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    if (!hasConversationMessages(db)) return undefined;
    const next = db.prepare<[number], TurnRow>(`SELECT * FROM ${conversationTurnRelation(db, conversationJobPrefix(agentId))}
      WHERE ${dispatchableTurn}
      ORDER BY CASE WHEN jobState='running' THEN 0 ELSE 1 END,createdAt,messageRow LIMIT 1`).get(Date.now());
    const jobs = new JobStore(db, false);
    const review = agentId === chief && authority ? pendingReview(db) : undefined;
    if (review && (review.state === "running" || !next || next.jobState !== "running" && review.createdAt <= next.createdAt)) {
      if (review.state !== "running" && (jobs.pauseReason() || jobs.reviews().length)) return;
      return runAgentMessage(agentId, review, authority);
    }
    if (!next) return undefined;
    const turn = projectTurn(next);
    if (!(turn.kind === "linked" && turn.job.state === "running") && (jobs.pauseReason() || jobs.reviews().length)) return undefined;
    return runAgentMessage(agentId, turn.message);
  } finally { db.close(); }
}

async function runAgentMessage(agentId: string, next: Pick<Message, "id" | "prompt" | "modelSelection">, reviewAuthority?: ReviewAuthority): Promise<boolean> {
  try {
    const selection = parseChiefModelSelection(next.modelSelection ? JSON.parse(next.modelSelection) : null);
    const request = { requestId: next.id, prompt: next.prompt };
    const result = await work(agentId, false, agentId === chief
      ? { ...request, kind: "chief-chat", modelSelection: selection, reviewAuthority }
      : { ...request, kind: "worker-chat" });
    if (result.state === "idle" || result.state === "busy") return false;
  } catch {
    withConversationAgent(agentId, db => {
      const jobs = new JobStore(db, false);
      const id = conversationJobId(agentId, next.id);
      const error = "The message could not start. Check agent setup before sending again.";
      if (!jobs.get(id)) {
        db.prepare("UPDATE chief_messages SET dispatchError=? WHERE id=?").run(error, next.id);
      } else {
        jobs.failBeforeStart(id, error);
      }
    });
  }
  return true;
}
