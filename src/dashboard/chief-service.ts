import fs from "node:fs";
import Database from "better-sqlite3";
import { agentDirectory, loadAgent, saveChiefAgentProfile, stateFile } from "../local-config.js";
import { withWorkerLock } from "../dispatch-lock.js";
import { agentIds, fleetPaused } from "../supervisor.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { JobStore, conversationJobPrefix, type Job } from "../state/jobs.js";
import { readWorkerProposal } from "../business-playbook.js";
import { chiefSearchActivity } from "../sales.js";
import { withFinance, withFinanceDatabase } from "../manual-finance.js";
import { salesDecisions } from "./sales-service.js";
import { workspaceActivity, workspaceChiefEvidence, workspaceProposals } from "./workspace-reads.js";
import { jobExecutionEvidence } from "./job-execution-evidence.js";
import { chiefModelCatalog, parseChiefModelSelection } from "../inference/chief-models.js";
import { workSessionEvidence } from "./work-sessions.js";
import { conversationIdentifier, conversationJobId, getConversation, hasConversationMessages, withConversationAgent, type Conversation, type Message } from "./conversation-records.js";
import { delegationRecovery, delegationsForJob } from "./delegation-service.js";
import { delegatedOutputs } from "./delegated-files.js";

const chief = "chief-of-staff";
const presets = new Set(["initials", "ink", "sage", "rose", "violet"]);

interface Profile {
  name: string;
  avatar: string;
  description: string;
  preference: string;
}

export function chiefExists(): boolean {
  return fs.existsSync(agentDirectory(chief));
}

function withChief<T>(action: (db: Database.Database) => T): T {
  return withConversationAgent(chief, action);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Enter valid conversation details.");
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, label: string, optional = false): string {
  if (typeof value !== "string" || value.length > max || (!optional && !value.trim())) throw new Error(`Enter ${label} up to ${max} characters.`);
  return value.trim();
}

function profile(): Profile {
  const config = loadAgent(agentDirectory(chief));
  return { name: config.name, avatar: "initials", description: "", preference: "", ...config.chiefProfile };
}

function avatar(value: unknown): string {
  if (typeof value !== "string" || value.length > 150_000) throw new Error("Choose a smaller avatar.");
  if (presets.has(value)) return value;
  const plain = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!plain?.[1]) throw new Error("Choose a PNG avatar.");
  const buffer = Buffer.from(plain[1], "base64");
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      buffer.toString("ascii", 12, 16) !== "IHDR" || buffer.readUInt32BE(16) < 1 || buffer.readUInt32BE(16) > 256 ||
      buffer.readUInt32BE(20) < 1 || buffer.readUInt32BE(20) > 256) throw new Error("Choose a resized PNG avatar.");
  return value;
}

export async function saveChiefProfile(input: unknown) {
  const data = record(input);
  const name = text(data.name, 120, "a name");
  const image = avatar(data.avatar);
  const description = text(data.description ?? "", 240, "a description", true);
  const preference = text(data.preference ?? "", 240, "a communication preference", true);
  if (!chiefExists()) throw new Error("Set up your Chief of Staff first.");
  const saved = await withWorkerLock(agentDirectory(chief), async () => {
    saveChiefAgentProfile(agentDirectory(chief), name, { avatar: image, description, preference });
    return profile();
  });
  if (!saved) throw new Error("Your team is working. Try saving the profile when the current job finishes.");
  return saved;
}

function orderedConversations(agentId: string, db: Database.Database) {
  const sessions = workSessionEvidence(db, conversationJobPrefix(agentId));
  return db.prepare<[], Conversation>("SELECT * FROM chief_conversations").all()
    .map(row => {
      const workSession = sessions.get(row.id);
      const first = db.prepare<[string], { sender: string | null }>("SELECT sender FROM chief_messages WHERE conversationId=? ORDER BY rowid LIMIT 1").get(row.id);
      return { ...row, updatedAt: workSession?.lastActivityAt ?? row.updatedAt, workSession, origin: first?.sender === "Chief of Staff" ? "delegation" : "owner" };
    }).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
}

function conversationPage(rows: ReturnType<typeof orderedConversations>, archived: boolean, before?: string) {
  const boundary = before === undefined ? null : /^(\d+):(.+)$/.exec(before);
  if (before !== undefined && (!boundary || !Number.isSafeInteger(Number(boundary[1])))) throw new Error("Invalid conversation page.");
  const timestamp = boundary ? Number(boundary[1]) : null;
  const id = boundary ? conversationIdentifier(boundary[2]) : null;
  const matching = rows.filter(row => Boolean(row.archived) === archived &&
    (timestamp === null || row.updatedAt < timestamp || (row.updatedAt === timestamp && id !== null && row.id.localeCompare(id) < 0)));
  const page = matching.slice(0, 100);
  const last = page.at(-1);
  return { rows: page, next: matching.length > 100 && last ? `${last.updatedAt}:${last.id}` : null };
}

function conversationLists(agentId: string, db: Database.Database, before?: string, archivedBefore?: string) {
  const rows = orderedConversations(agentId, db);
  const active = conversationPage(rows, false, before);
  const archived = conversationPage(rows, true, archivedBefore);
  return { conversations: active.rows, archivedConversations: archived.rows,
    conversationsNext: active.next, archivedConversationsNext: archived.next };
}

export function chiefProfile() { return profile(); }

export function chiefConversations(before?: string, archivedBefore?: string) {
  return withChief(db => conversationLists(chief, db, before, archivedBefore));
}

export function agentConversations(agentId: string, before?: string, archivedBefore?: string) {
  return withConversationAgent(agentId, db => {
    const jobs = new JobStore(db, false);
    return { ...conversationLists(agentId, db, before, archivedBefore),
      paused: fleetPaused() || Boolean(jobs.pauseReason()) || jobs.reviews().length > 0 };
  });
}

function linkedWorkers() {
  const links = withFinanceDatabase(db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='growth_worker_commitments'").get()) return new Map<string, { id: string; name: string }>();
    const rows = db.prepare<[], { jobId: string; agentId: string }>("SELECT jobId,agentId FROM growth_worker_commitments").all();
    const links = new Map<string, { id: string; name: string }>();
    for (const row of rows) {
      try {
        const directory = agentDirectory(row.agentId);
        if (fs.existsSync(stateFile(directory))) links.set(row.jobId, { id: row.agentId, name: loadAgent(directory).name });
      } catch { /* An unavailable worker is not a confirmed creation. */ }
    }
    return links;
  });
  for (const id of agentIds()) {
    if (id === chief) continue;
    try {
      const directory = agentDirectory(id);
      const config = loadAgent(directory);
      if (config.proposalJobId && fs.existsSync(stateFile(directory))) links.set(config.proposalJobId, { id, name: config.name });
    } catch { /* An unavailable worker is not a confirmed creation. */ }
  }
  return links;
}

function publicJob(agentId: string, db: Database.Database, message: Message, job: Job | undefined, reader: ReturnType<typeof jobExecutionEvidence>) {
  const id = conversationJobId(agentId, message.id);
  const evidence = job ? reader.detail(job) : undefined;
  const proposal = agentId === chief && job?.state === "succeeded" && !!job.output && !!readWorkerProposal(job.output);
  const worker = proposal ? linkedWorkers().get(id) : undefined;
  return {
    id: message.id, text: message.text, createdAt: message.createdAt, jobId: id,
    sender: message.sender ?? "You",
    delegation: message.delegationId && message.originConversationId ? {
      id: message.delegationId, parentId: message.parentDelegationId, originConversationId: message.originConversationId, originJobId: message.originJobId,
    } : undefined,
    delegations: agentId === chief ? delegationsForJob(db, id).map(row => ({ ...row, outputs: delegatedOutputs(row) })) : [],
    workMode: evidence?.workMode ?? (fileWorkScope(db, id)?.agentId === agentId ? "files" : "text"),
    state: job?.state ?? (message.dispatchError ? "failed" : "queued"),
    jobExists: Boolean(job),
    ownerResolved: evidence?.ownerResolved ?? false,
    hasCommittedOutput: evidence?.hasCommittedOutput ?? false,
    recovery: agentId !== chief && message.delegationId && !evidence?.ownerResolved && (job?.error || message.dispatchError)
      ? delegationRecovery(agentId, job?.error ?? message.dispatchError ?? "", message.conversationId) : undefined,
    output: job?.output ?? null, error: job?.error ?? message.dispatchError,
    sources: evidence?.sources ?? [], unassociatedSources: evidence?.unassociatedSources ?? [],
    sourcesUnavailable: evidence?.sourcesUnavailable ?? false,
    evidenceAvailability: evidence?.evidenceAvailability, partialEvidence: evidence?.partialEvidence ?? [],
    connectorEvidenceUnavailable: evidence?.connectorEvidenceUnavailable ?? [],
    activity: evidence?.events ?? [], attempts: evidence?.attempts ?? [], subagents: evidence?.subagents ?? [],
    currentActivity: evidence?.activity, partialOutput: evidence?.partialOutput, proposal: proposal && !worker, worker,
    checkedAt: reader.checkedAt,
    startedAt: evidence?.startedAt ?? null, finishedAt: evidence?.finishedAt ?? null,
    lastEventAt: evidence ? evidence.lastEventAt : message.createdAt, lastObservedAt: evidence?.lastObservedAt ?? null,
    fresh: evidence?.fresh ?? false, execution: evidence?.execution ?? "inactive",
  };
}

export function chiefConversation(id: string, before?: string) { return agentConversation(chief, id, before); }

export function agentConversation(agentId: string, id: string, before?: string, pageSize: 3 | 50 = 50) {
  return withConversationAgent(agentId, db => db.transaction(() => {
    const conversation = getConversation(db, conversationIdentifier(id));
    const boundary = before ? db.prepare<[string, string], { rowid: number }>(
      "SELECT rowid FROM chief_messages WHERE conversationId=? AND id=?",
    ).get(id, conversationIdentifier(before)) : undefined;
    if (before && !boundary) throw new Error("Conversation page not found.");
    const rows = db.prepare<[string, number | null, number | null, number], Message>(
      "SELECT * FROM chief_messages WHERE conversationId=? AND (? IS NULL OR rowid<?) ORDER BY rowid DESC LIMIT ?",
    ).all(id, boundary?.rowid ?? null, boundary?.rowid ?? null, pageSize + 1);
    const page = rows.slice(0, pageSize);
    const workSession = workSessionEvidence(db, conversationJobPrefix(agentId), id).get(id);
    const ordered = orderedConversations(agentId, db);
    const active = ordered.filter(row => !row.archived);
    const index = active.findIndex(row => row.id === id);
    const reader = jobExecutionEvidence(db, agentId);
    const jobs = new JobStore(db, false);
    const records = page.map(message => ({ message, job: jobs.get(conversationJobId(agentId, message.id)) }));
    reader.prepareDetails(records.flatMap(({ job }) => job ? [job.id] : []));
    return { ...conversation, updatedAt: workSession?.lastActivityAt ?? conversation.updatedAt, workSession,
      origin: ordered.find(row => row.id === id)?.origin ?? "owner",
      archived: Boolean(conversation.archived), messages: records.reverse().map(({ message, job }) => publicJob(agentId, db, message, job, reader)),
      olderConversationId: index >= 0 ? active[index + 1]?.id ?? null : null,
      newerConversationId: index > 0 ? active[index - 1]?.id ?? null : null,
      next: rows.length > pageSize ? page.at(-1)?.id ?? null : null };
  })());
}

export function dispatchAgentMessage(agentId: string): Promise<boolean> | undefined {
  if (fleetPaused()) return undefined;
  // A missing job is a legacy pending message. Its saved prompt and message ID are still authoritative.
  const db = new Database(stateFile(agentDirectory(agentId)), { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    if (!hasConversationMessages(db)) return undefined;
    const next = db.prepare<[number], Message & { jobState: string | null }>(`SELECT m.*,j.state AS jobState FROM chief_messages m
      LEFT JOIN agent_jobs j ON j.id='${conversationJobPrefix(agentId)}'||m.id
      WHERE m.dispatchError IS NULL AND (j.id IS NULL OR j.state='running' OR (j.state='queued' AND j.due_at<=?))
      ORDER BY CASE WHEN j.state='running' THEN 0 ELSE 1 END,m.createdAt,m.rowid LIMIT 1`).get(Date.now());
    if (!next) return undefined;
    const jobs = new JobStore(db, false);
    if (next.jobState !== "running" && (jobs.pauseReason() || jobs.reviews().length)) return undefined;
    return runAgentMessage(agentId, next);
  } finally { db.close(); }
}

async function runAgentMessage(agentId: string, next: Message): Promise<boolean> {
  try {
    const { work } = await import("../agent/worker.js");
    const selection = parseChiefModelSelection(next.modelSelection ? JSON.parse(next.modelSelection) : null);
    const request = { requestId: next.id, prompt: next.prompt };
    const result = await work(agentId, false, agentId === chief
      ? { ...request, kind: "chief-chat", modelSelection: selection }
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

type DecisionKind = "proposal" | "sales" | "purchase";
type OwnerDecision = { id: string; kind: DecisionKind; title: string; href: string; action: string };

export function workspaceOwnerDecisions(agentId?: string, jobIds?: readonly string[]) {
  const rows: OwnerDecision[] = [];
  const unavailable: DecisionKind[] = [];
  const matches = (id: string) => jobIds === undefined || jobIds.includes(id);
  if (!agentId || agentId === chief) try {
    const workers = linkedWorkers();
    const proposals = workspaceProposals(-1).filter(item => matches(item.id) && !workers.has(item.id));
    rows.push(...proposals.map(item => ({
      id: item.id, title: item.name, href: `/inbox/worker-proposals/${item.id}`, action: "Review proposed agent", kind: "proposal" as const,
    })));
  } catch { unavailable.push("proposal"); }
  if ((!agentId || agentId === chief) && jobIds === undefined) try {
    const decisions = salesDecisions(-1).pending;
    rows.push(...decisions.map(item => ({
      id: item.id, title: item.organization, href: `/work?view=sales&lead=${encodeURIComponent(item.id)}`, action: item.reason, kind: "sales" as const,
    })));
  } catch { unavailable.push("sales"); }
  try {
    const purchases = withFinance(finance => finance.purchases().filter(item =>
      item.status === "pending" && (!agentId || item.agent === agentId) &&
      (jobIds === undefined || (item.id.startsWith(`${item.agent}:`) && matches(item.id.slice(item.agent.length + 1))))));
    rows.push(...purchases.map(item => ({
      id: item.id, title: item.merchant, href: `/finance?tab=purchases&agent=${encodeURIComponent(item.agent)}`, action: "Review purchase", kind: "purchase" as const,
    })));
  } catch { unavailable.push("purchase"); }
  return { rows, unavailable };
}

export function chiefOverview() {
  let identity;
  let identityAvailable = true;
  if (chiefExists()) try {
    identity = withChief(db => {
    const jobs = new JobStore(db, false);
    return { profile: profile(), ...conversationLists(chief, db),
      paused: fleetPaused() || !!jobs.pauseReason() || jobs.reviews().length > 0 };
    });
  } catch { identityAvailable = false; }
  const checkedAt = Date.now();
  const activity = workspaceActivity(checkedAt);
  const { reviews, chargeReviews, partial: partialAgents, ...snapshot } = activity;
  let partial = !identityAvailable || partialAgents.length > 0;
  const attention = reviews.map(job => ({
    title: job.title, href: `/jobs/${job.agentId}/${job.id}`, action: "Review job",
  }));
  attention.push(...chargeReviews.slice(0, 30).map(agent => ({
    title: agent.agentName, href: `/agents/${agent.agentId}?tab=jobs#reviews`,
    action: `Review ${agent.count} model ${agent.count === 1 ? "charge" : "charges"}`,
  })));
  let search = { searchStatus: null, sources: [] } as ReturnType<typeof chiefSearchActivity>;
  let searchUnavailable = false;
  try { search = chiefSearchActivity(); } catch { partial = searchUnavailable = true; }
  const decisions = workspaceOwnerDecisions();
  snapshot.summary.review += decisions.rows.length;
  partial ||= decisions.unavailable.length > 0;
  const decisionLimits = { proposal: 30, sales: 20, purchase: 10 };
  for (const kind of ["proposal", "sales", "purchase"] as const) {
    attention.push(...decisions.rows.filter(row => row.kind === kind).slice(0, decisionLimits[kind])
      .map(({ title, href, action }) => ({ title, href, action })));
  }
  snapshot.summary.complete = !partial;
  let composerModels = null;
  if (identity) try { composerModels = chiefModelCatalog(loadAgent(agentDirectory(chief)), agentDirectory(chief)); } catch { /* Model availability is separate from workspace status. */ }
  return { profile: identity?.profile ?? null, composerModels, conversations: identity?.conversations ?? [],
    archivedConversations: identity?.archivedConversations ?? [], conversationsUnavailable: !identityAvailable,
    conversationsNext: identity?.conversationsNext ?? null, archivedConversationsNext: identity?.archivedConversationsNext ?? null,
    ...snapshot, attention, ...search, searchUnavailable, partial,
    ...workspaceChiefEvidence(checkedAt), partialAgents, paused: identity?.paused ?? fleetPaused(), operation: undefined };
}
