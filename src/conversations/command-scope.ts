import type { CommandAccess } from "./command-visibility.js";
import { createHash } from "node:crypto";
import { fleetPaused } from "../state/fleet-state.js";
import { agentIds, isAgentId } from "../fleet-paths.js";
import { operationStore, withOperationReadSnapshot } from "../commerce/commercial-store.js";
import type { Venture } from "../commerce/ventures.js";
import { readFinanceProjection, readFinanceRecords } from "../manual-finance.js";
import { salesLead } from "../sales.js";
import { workspaceOwnerDecisions } from "../dashboard/chief-service.js";
import { answerCommandRead } from "./command-reads.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { ConversationRejected } from "./conversation-records.js";
import type { CommandScope } from "./command-resolver.js";
import type { CommandAnswer, CommandRequest } from "./command-records.js";

export class ScopeRejected extends ConversationRejected {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function unavailable(): never {
  throw new ScopeRejected(404, "context_unavailable", "This record is unavailable. Reopen it or remove the context.");
}

type Selection = { scope: CommandScope; contextRevision?: string; contextAgent?: string };
type Context = Selection & { label: string; summary: string; parent?: Context };
const revisionOf = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// This checkout isolates each fleet in its own dashboard process. A fleet Job
// is not evidence of an assignment to a particular commercial venture.
function workspace(): Context {
  const label = process.env.ARCHIPELAGO_BUSINESS_NAME || "Main business";
  const paused = fleetPaused();
  return { scope: { kind: "business", businessId: "workspace" }, label, contextRevision: revisionOf([label, paused]),
    summary: paused ? "Automation is paused for this business." : "Automation is not paused for this business. Check Jobs for current activity." };
}

type Business = Pick<Venture, "id" | "name" | "managerId" | "state" | "reason" | "evidence" | "netCents" | "retiredAt">;

function businesses(id?: string): Context[] {
  return operationStore(false, db => db.prepare<[string | null], Business>(`
    SELECT id, name, managerId, state, reason, evidence, netCents, retiredAt
    FROM ventures WHERE id = coalesce(?, id) AND reason <> 'Evidence unavailable. Work paused.'
    ORDER BY name, id LIMIT 100`).all(id ?? null).map(row => ({
      scope: { kind: "business", businessId: row.id } as const, label: row.name,
      contextRevision: revisionOf(row), summary: `This business is ${row.state}.`,
    })));
}

function decision(kind: string, id: string, parent: Context): Context {
  const match = (key: string) => id.startsWith("ref-") ? id === "ref-" + digest(key) : key === id;
  let label: string, key: string, evidence: unknown;
  if (kind === "purchase") {
    const purchase = readFinanceRecords(store => store.purchases().find(item => item.status === "pending" && match(item.id)));
    if (!purchase || !agentIds().includes(purchase.agent)) unavailable();
    key = purchase.id;
    label = "Purchase · " + purchase.merchant;
    evidence = purchase;
  } else {
    const pending = workspaceOwnerDecisions();
    const entry = pending.rows.find(row => row.kind === kind && match(row.id));
    if (!entry || pending.unavailable.includes(entry.kind)) unavailable();
    key = entry.id;
    label = (kind === "sales" ? "Sales · " : "Proposal · ") + entry.title;
    if (kind === "proposal") {
      const job = workspaceJob("chief-of-staff", key);
      if (!job?.proposal) unavailable();
      evidence = [entry, job.output];
    } else evidence = ["business-tools", "demand-test"].includes(key) ? entry : [entry, salesLead(key)];
  }
  return { scope: { kind: "record", businessId: "workspace", recordType: kind, recordId: "ref-" + digest(key) },
    contextRevision: revisionOf([parent.contextRevision, kind, evidence]), label, parent,
    summary: "This decision is still pending. Review the original record before deciding." };
}

const digest = (id: string) => createHash("sha256").update(id).digest("hex");
const decisions = ["purchase", "proposal", "sales"];

function resolveRecord(kind: string, id: string, agent: string | null, access?: CommandAccess): Context {
  const parent = workspace();
  if (kind === "business" && id === "workspace" && agent === null) return parent;
  if (kind === "business" && agent === null && /^business-[a-f0-9]{24}$/.test(id)) return businesses(id)[0] ?? unavailable();
  if (decisions.includes(kind) && agent === null) return decision(kind, id, parent);
  if (kind === "budget" && id === "operating" && agent === null) {
    const budget = readFinanceProjection((_, finance) => finance.baseBudget());
    if (!budget.configured) unavailable();
    return { scope: { kind: "record", businessId: "workspace", recordType: "budget", recordId: id },
      label: "Operating budget", parent, contextRevision: revisionOf([parent.contextRevision, budget]),
      summary: "The configured starting capital is " + new Intl.NumberFormat("en-AU", {
        style: "currency", currency: "AUD", currencyDisplay: "code",
      }).format(budget.seedCents / 100) + "." };
  }
  if (kind !== "job" || !agent || !isAgentId(agent) || !agentIds().includes(agent) ||
      !/^[a-zA-Z0-9-]{1,128}$/.test(id)) unavailable();
  const job = workspaceJob(agent, id, access);
  if (!job) unavailable();
  // The commerce dispatcher records an explicit, admitted assignment. Never
  // infer a Business from a manager name, a Job prompt or a URL hint.
  const owner = id.startsWith("commercial-venture-") ? withOperationReadSnapshot(() => {
    if (agent !== "chief-of-staff") unavailable();
    const assignment = operationStore(false, db => db.prepare<[string], { business: string }>(
      "SELECT business FROM venture_assignments WHERE jobId=? AND admitted=1").get(id));
    if (!assignment) unavailable();
    return businesses(assignment.business)[0] ?? unavailable();
  }) : parent;
  if (owner.scope.kind !== "business") unavailable();
  const label = `Job · ${job.agentName} · ${id.length > 20 ? "…" + id.slice(-10) : id}`;
  const contextRevision = revisionOf([owner.contextRevision, agent, id, job.state, job.dueAt,
    job.agentName, job.ownerResolved, job.fresh, job.prompt, job.output]);
  const scope: CommandScope = { kind: "record", businessId: owner.scope.businessId, recordType: "job", recordId: id };
  const summary = {
    queued: "This job is queued.",
    running: job.fresh ? "This job is running." : "Current execution could not be confirmed.",
    succeeded: "This job finished successfully.",
    needs_review: "This job needs review.",
    failed: "This job failed.",
  }[job.state];
  return { scope, contextAgent: agent, contextRevision, label, parent: owner, summary };
}

function resolve(kind: string, id: string, agent: string | null, expected: string | null, access?: CommandAccess) {
  try {
    const context = resolveRecord(kind, id, agent, access);
    if (expected !== null && expected !== context.contextRevision) {
      throw new ScopeRejected(409, "context_changed", "This record changed. Refresh the context before sending.");
    }
    return context;
  } catch (error) {
    if (error instanceof ScopeRejected) throw error;
    return unavailable();
  }
}

export function commandContext(query: URLSearchParams, access?: CommandAccess) {
  if (!query.size) {
    try { return { businesses: [workspace(), ...businesses()] }; }
    catch { return { businesses: [workspace()], partial: true }; }
  }
  const kind = query.get("kind"), id = query.get("id");
  if (!kind || !id || id.length > 512 || [...query.keys()].some(key => query.getAll(key).length !== 1 ||
      !["kind", "id", "agentId", "revision", "decisionKind"].includes(key))) unavailable();
  const decisionKind = query.get("decisionKind");
  if (kind === "decision" ? !decisionKind || !decisions.includes(decisionKind) : decisionKind !== null || decisions.includes(kind)) unavailable();
  return resolve(decisionKind ?? kind, id, query.get("agentId"), query.get("revision"), access);
}

// Parse into a stable shape before replay comparison. Read the current version
// only for a new turn, so a later change never invalidates a saved receipt.
export function parseCommandScope(data: Record<string, unknown>): Selection {
  const { scope, contextRevision, contextAgent } = data;
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) unavailable();
  const keys = Object.keys(scope).length;
  const { kind, businessId, recordType, recordId } = scope as Record<string, unknown>;
  if (kind === "portfolio" && keys === 1 && contextRevision === undefined && contextAgent === undefined) {
    return { scope: { kind } };
  }
  if (typeof businessId !== "string" || typeof contextRevision !== "string" || !/^[a-f0-9]{64}$/.test(contextRevision)) unavailable();
  if (kind === "business" && keys === 2 && contextAgent === undefined) return { scope: { kind, businessId }, contextRevision };
  if (kind !== "record" || keys !== 4 || typeof recordId !== "string" || typeof recordType !== "string" ||
      !["job", "budget", ...decisions].includes(recordType)) unavailable();
  if (recordType !== "job" && contextAgent === undefined) return { scope: { kind, businessId, recordType, recordId }, contextRevision };
  if (recordType !== "job" || typeof contextAgent !== "string") unavailable();
  return { scope: { kind, businessId, recordType, recordId }, contextRevision, contextAgent };
}

export function verifyCommandScope(request: Selection, access?: CommandAccess) {
  const { scope, contextRevision, contextAgent } = request;
  if (scope.kind === "portfolio") return;
  const current = scope.kind === "business"
    ? resolve("business", scope.businessId, null, contextRevision!)
    : resolve(scope.recordType, scope.recordId, contextAgent ?? null, contextRevision!, access);
  if (JSON.stringify(current.scope) !== JSON.stringify(scope)) unavailable();
  return current;
}

export function answerSelectedRecord(request: CommandRequest, context: Context, observedAt: number): CommandAnswer | undefined {
  if (request.modelSelection) return;
  if (context.scope.kind === "business" && context.scope.businessId !== "workspace") {
    const answer = answerCommandRead(request, observedAt);
    if (answer) return answer;
  }
  const budget = context.scope.kind === "record" && context.scope.recordType === "budget";
  const question = request.text.trim().replace(/\s+/g, " ");
  const status = /^what(?: is|[’']s) (?:the |its )?status[?.]?$/i.test(question);
  const jobStatus = context.scope.kind === "record" && context.scope.recordType === "job" &&
    /^what(?: is|[’']s) (?:this job[’']s status|the status of this job)[?.]?$/i.test(question);
  if (!status && !jobStatus && !(budget && /^what are my operating funds[?.]?$/i.test(question))) return;
  return { version: 1, kind: "answer", operationType: "record_status", state: "completed", observedAt,
    output: context.summary, currency: "AUD", rows: [],
    sources: [{ id: "context", kind: context.scope.kind, observedAt, availability: "current", revision: context.contextRevision! }],
    coverage: { assessed: 1, missing: 0, total: 1 }, next: [], jobId: null, approvalId: null };
}
