import { agentIds } from "../fleet-paths.js";
import { agentDirectory, loadAgent } from "../local-config.js";
import { minimiseEvidence, ownerDirection } from "../conversations/command-evidence.js";
import { delegationContext, ownerTaskEvidence } from "../conversations/delegation-records.js";
import type { ConversationExecutionContext } from "./conversation-tools.js";

function named(direction: string, value: unknown) {
  return typeof value === "string" && value.length > 0 &&
    direction.split(/[\s,;()]+/).some(token => token.replace(/[.!?]$/, "") === value);
}

// Read only the addressee of the outer imperative. Names inside the task
// (including a summary or a quotation) cannot authorise another Worker.
function assignedWorker(direction: string, workerId: unknown) {
  if (typeof workerId !== "string") return false;
  const direct = direction.replace(/^review (?:past work|worker conversations) and /i, "");
  const assignment = /^(ask|assign|delegate)\s+(.+?)\s+(to|for)\s+(.+)$/i.exec(direct);
  // Only an explicitly open assignment leaves Worker selection to the Chief.
  if (!assignment) return /^(?:assign|delegate) routine (?:tasks|work)[.!]?$/i.test(direct);
  const [, verb, subject, preposition, task] = assignment;
  if (/^a worker$/i.test(subject)) return true;

  const workers = agentIds().filter(id => id !== "chief-of-staff").map(id => {
    try { return { id, name: loadAgent(agentDirectory(id)).name.trim().toLowerCase() }; }
    catch { return { id, name: id }; }
  });
  function resolve(list: string) {
    return list.toLowerCase().split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map(target => {
      const matches = workers.filter(worker => worker.id === target || worker.name === target);
      return matches.length === 1 ? matches[0].id : undefined;
    });
  }
  const targets = resolve(subject);
  if (targets.every(Boolean)) return targets.includes(workerId);
  // "Assign the report to Alpha" places the addressee after the task.
  if (/^ask$/i.test(verb) || !/^to$/i.test(preposition) || targets.some(Boolean)) return false;
  const recipients = resolve(task.replace(/[.!?]$/, ""));
  return recipients.every(Boolean) && recipients.includes(workerId);
}

/** Restrict the legacy authorised-work surface using the admitted message, never the assembled prompt. */
export function chiefToolPermission({ db, scope }: ConversationExecutionContext, name: string, raw: string) {
  const task = ownerTaskEvidence(db, scope)?.tasks[0];
  if (!task) {
    // An application-generated review can inspect and revise its linked work, never start new work.
    return delegationContext(db, scope).kind === "review" &&
      ["list_delegated_files", "read_delegated_file", "revise_delegated_work"].includes(name);
  }
  const direction = ownerDirection(task);
  let args: Record<string, unknown>;
  try { args = JSON.parse(raw); } catch { return false; }
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  const summary = /\b(?:summari[sz]e|summary|explain|explanation|paraphrase|translate)\b/i.test(direction);
  const mail = /^(?:send|email|mail|reply|respond|notify|write back|(?:prepare|draft|write|compose) (?:an? )?(?:ordinary )?(?:email|reply|message))\b/i.test(direction);
  switch (name) {
    case "read_file": return named(direction, args.path);
    case "list_files": return /^(?:list|show) (?:the |my )?(?:workspace |local )?files\b/i.test(direction);
    case "write_file":
    case "mkdir": {
      // A named input is not an output. Require the path as the direct object or explicit destination.
      const destination = /^(?:write|save|make|create|update|edit|prepare)\s+(?:.*?\s+(?:to|as|in)\s+)?(?:the\s+)?(?:file\s+|directory\s+)?(\S+)/i.exec(direction);
      return !summary && !!destination && named(destination[1], args.path);
    }
    case "gmail_read_thread": return named(direction, args.threadId) && /\b(?:mail|gmail|email|thread|reply)\b/i.test(direction);
    case "gmail_search":
    case "web_search":
      return (name === "gmail_search" ? /\b(?:gmail|mail|email)\b/i : /\b(?:web|public|website|research|search)\b/i).test(direction)
        && typeof args.query === "string" && args.query.length >= 3 && minimiseEvidence(args.query) === args.query
        && direction.toLowerCase().includes(args.query.toLowerCase());
    case "web_read":
    case "cite_source": return /\b(?:web|public|website|research|search)\b/i.test(direction);
    case "gmail_prepare_draft": return !summary && mail && (named(direction, args.to) || named(direction, args.threadId));
    case "gmail_send": return (!summary && mail) || (/^check the outcome of draft\b/i.test(direction) && named(direction, args.draftId));
    case "delegate_work": return assignedWorker(direction, args.workerId);
    case "spawn_subagent": {
      if (summary) return false;
      if (/^(?:assign|delegate)\s/i.test(direction)) return true;
      // A temporary public check stays in this Job. It needs no permanent
      // Worker assignment and cannot inherit unrelated context or tools.
      return /^(?:check|research|search|find|look up|verify|review)\s/i.test(direction) &&
        /\b(?:web|public|website|online)\b/i.test(direction) &&
        args.task === direction && minimiseEvidence(direction) === direction && !args.context &&
        args.fileAccess === "none" && args.researchAccess === "public" &&
        (args.mailAccess === undefined || args.mailAccess === "none");
    }
    // The lifecycle looks up only helpers accepted by this very Job.
    case "collect_subagent": return true;
    case "list_worker_conversations":
    case "read_worker_conversation": return /\b(?:past work|worker conversations)\b/i.test(direction);
    case "list_delegated_files":
    case "read_delegated_file": return /\b(?:outputs?|delegated files?)\b/i.test(direction);
    case "growth_status": return /\b(?:growth|funding|capital|budget)\b/i.test(direction);
    case "business_plan": return /\bbusiness plans?\b/i.test(direction) &&
      (["list", "preview", "readiness", "sample"].includes(String(args.action)) ||
       (!summary && /^save\b/i.test(direction) && args.action === "save"));
    default: return false;
  }
}
