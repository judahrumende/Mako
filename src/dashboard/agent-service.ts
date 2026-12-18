import { activeAgentIds, workforceRetirementStatus } from "../worker-retirement-state.js";
import type Database from "better-sqlite3";
import { readFinanceRecords } from "../manual-finance.js";
import { agentDirectory, agentIds, isAgentId } from "../fleet-paths.js";
import { canRunUnattended, loadAgent, type NewAgentInput, type ProviderId } from "../local-config.js";
import { readUsage, usageToReview, type jobAttempts } from "../state/provider-usage.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { approvedModelSpending, reviewedJobProvider } from "../inference/approved-model-spending.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { OPENAI_MODEL } from "../inference/openai-session.js";
import { LearnedSkills } from "../agent/learned-skills.js";
import { executionStatus, JobStore } from "../state/jobs.js";
import { readAgentSnapshot } from "../state/agent-snapshot.js";
import { connectionCheckedAt, credentialStatus, managedRouterKeyStatus } from "../inference/credentials.js";
import { openRouterKeySource } from "../agent/provider.js";
import { fleetPaused } from "../state/fleet-state.js";
import { parseProposalApproval, type ProposalApproval } from "../business-playbook.js";
import { visibleJobPrompt, workspaceRoster } from "../jobs/workspace-reads.js";
import { teamDirectory } from "../team-ownership.js";
import { jobExecutionEvidence } from "../jobs/job-execution-evidence.js";
import { createWorkerFromApproval } from "../worker-approval.js";
import { profileIdentity } from "./profile-identity.js";
import { workforceGrowth, type WorkforceAgent } from "../workforce-growth.js";

export interface AgentSummary {
  id: string;
  name: string;
  avatar?: string;
  taskSummary: string | null;
  needsKey: boolean;
  state: "running" | "paused" | "queued" | "idle" | "unavailable";
  fresh: boolean;
  execution: "fresh" | "unconfirmed" | "inactive";
  lastObservedAt: number | null;
  providerChain: ProviderId[];
  preferredProvider?: ProviderId;
  canAuthorizeWork?: boolean;
  connectionCheckedAt: number | null;
  monthTokens: number;
  todayTokens: number;
  callsThisMonth: number;
  nextJobAt: string | null;
  lastJobState: string | null;
  unresolvedUsage: number;
  usageReviewCount: number;
  needsReview: number;
  attentionCount: number;
  earnings: "earning" | "not-earning" | "unavailable";
}

export interface FleetOverview {
  agents: AgentSummary[];
  finances: {
    grossCents: number | null;
    netCents: number | null;
    spentCents: number | null;
    paidCount: number | null;
  };
  totals: {
    count: number;
    running: number;
    queued: number;
    monthTokens: number;
    todayTokens: number;
    callsThisMonth: number;
  };
}

interface AgentFinances {
  grossCents: number;
  paidCount: number;
}

export interface AgentDetail {
  id: string;
  name: string;
  avatar: string;
  state: AgentSummary["state"];
  pauses: ReturnType<JobStore["pauses"]> & { fleet: boolean };
  fresh: boolean;
  execution: AgentSummary["execution"];
  providerChain: ProviderId[];
  preferredProvider: ProviderId;
  nextProvider: ProviderId;
  nextModel?: string;
  nextModelUnavailableReason: string | null;
  nextJob: { provider: ProviderId; model: string | null; unavailableReason: string | null };
  connectionCheckedAt: number | null;
  monthTokens: number;
  todayTokens: number;
  unresolvedUsage: number;
  unattended: boolean;
  monthlyLimitNanos?: number;
  maxRequestNanos?: number;
  approvedPlanLimitNanos?: number;
  jobs: AgentJob[];
  reviews: AgentJob[];
  usageReviews: ReturnType<typeof usageToReview>;
  missingPrimaryKey: ProviderId | null;
  skills: ReturnType<LearnedSkills["list"]>;
  schedules: ReturnType<JobStore["schedules"]>;
  credentials: Array<{ provider: ProviderId; source: "managed" | "external"; configured: boolean }>;
  providers: Array<{
    provider: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    costNanos: number | null;
  }>;
}

interface AgentJob extends ReturnType<ReturnType<typeof jobExecutionEvidence>["summary"]> {
    id: string;
    state: string;
    trigger: string;
    prompt: string;
    output: string | null;
    error: string | null;
    dueAt: string;
    attempts: ReturnType<typeof jobAttempts>;
}

export type CreateAgentPayload = NewAgentInput & { proposalApproval?: ProposalApproval; launchAutopilot?: true; mandateRevision?: number };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maximum: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) {
    throw new Error(`Enter ${field} using 1 to ${maximum} characters.`);
  }
  return value.trim();
}

export function parseCreateAgentPayload(value: unknown): CreateAgentPayload {
  const data = record(value);
  const base = {
    id: text(data.id, "an agent ID", 32),
    name: text(data.name, "an agent name", 120),
    instructions: text(data.instructions, "agent instructions", 8_000),
    ...(data.provider === "openai" ? { provider: "openai" as const }
      : data.provider === "chatgpt" ? { provider: "chatgpt" as const }
      : { openRouterKey: text(data.openRouterKey, "an OpenRouter API key", 4_096) }),
  };
  if (data.launchAutopilot !== undefined) {
    if (data.launchAutopilot !== true || base.id !== "chief-of-staff" || data.provider !== "openai" || data.proposalApproval !== undefined) {
      throw new Error("Autopilot setup requires a Chief of Staff with both AI connections.");
    }
    const revision = Number.isSafeInteger(data.mandateRevision) && Number(data.mandateRevision) > 0
      ? Number(data.mandateRevision) : undefined;
    return { ...base, launchAutopilot: true, mandateRevision: revision };
  }
  if (data.proposalApproval === undefined) return base;
  return {
    ...base,
    proposalApproval: parseProposalApproval(data.proposalApproval),
  };
}

function tokenTotal(usage: { inputTokens: number; outputTokens: number }): number {
  return usage.inputTokens + usage.outputTokens;
}

function agentFacts(db: Database.Database, checkedAt = Date.now()) {
  const jobs = new JobStore(db, false);
  const running = jobs.running();
  const next = jobs.next();
  const now = new Date(checkedAt);
  const month = `${now.toISOString().slice(0, 7)}-01`;
  const monthUsage = readUsage(db, month);
  const todayUsage = readUsage(db, now.toISOString().slice(0, 10));
  const allUsage = readUsage(db);
  const state: AgentSummary["state"] = running ? "running" : jobs.pauseReason() || fleetPaused() ? "paused" : next ? "queued" : "idle";
  const execution = running ? executionStatus(running, checkedAt) : "inactive";
  return { jobs, running, next, month, monthUsage, todayUsage, allUsage, state, execution, checkedAt };
}

function agentFinances(id: string): AgentFinances | null {
  try {
    const receipts = readFinanceRecords(finance => finance.receipts(id)) ?? [];
    return { grossCents: receipts.reduce((sum, receipt) => sum + receipt.amountCents, 0), paidCount: receipts.length };
  } catch {
    return null;
  }
}

async function summaryFor(id: string): Promise<{ agent: AgentSummary; finance: AgentFinances | null }> {
  try {
    return readAgentSnapshot(id, (db, config, directory) => {
      const { jobs, running, next, monthUsage, todayUsage, allUsage, state, execution } = agentFacts(db);
      const finance = agentFinances(id);
      const latest = jobs.recent()[0];
      const needsReview = jobs.reviews().length;
      const { policy, credential, canAuthorizeWork } = providerCapabilities(config, directory);
      const keys = running ? [] : config.providerChain.map(provider => {
        if (provider === policy.monetary?.provider && credential?.configured) return "present";
        if (provider === "openrouter") {
          return openRouterKeySource(config).kind === "managed" ? managedRouterKeyStatus(directory) : "external";
        }
        return credentialStatus(directory, provider).configured ? "present" : "missing";
      });
      const needsKey = keys.includes("missing");
      const usageReviewCount = usageToReview(db, execution === "fresh" ? running : undefined).length;
      const attentionCount = needsReview + usageReviewCount + Number(needsKey);
      const agent: AgentSummary = {
        id,
        ...profileIdentity(config),
        taskSummary: config.instructions.trim().split(/\r?\n|(?<=[.!?])\s/u, 1)[0]?.slice(0, 96) || null,
        needsKey,
        state: keys.includes("unavailable") ? "unavailable" : state,
        fresh: execution === "fresh", execution, lastObservedAt: running?.lastObservedAt ?? null,
        providerChain: config.providerChain,
        preferredProvider: policy.preferred,
        canAuthorizeWork,
        connectionCheckedAt: connectionCheckedAt(db, directory, config),
        monthTokens: tokenTotal(monthUsage),
        todayTokens: tokenTotal(todayUsage),
        callsThisMonth: monthUsage.calls,
        nextJobAt: next ? new Date(next.dueAt).toISOString() : jobs.nextSchedule() === undefined
          ? null : new Date(jobs.nextSchedule()!).toISOString(),
        lastJobState: latest?.state ?? null,
        unresolvedUsage: allUsage.unresolved,
        usageReviewCount,
        needsReview,
        attentionCount,
        earnings: finance === null ? "unavailable" : finance.grossCents > 0 ? "earning" : "not-earning",
      };
      return { agent, finance };
    });
  } catch {
    const agent: AgentSummary = {
      id,
      name: id,
      taskSummary: null,
      needsKey: false,
      state: "unavailable",
      fresh: false, execution: "inactive", lastObservedAt: null,
      providerChain: [],
      connectionCheckedAt: null,
      monthTokens: 0,
      todayTokens: 0,
      callsThisMonth: 0,
      nextJobAt: null,
      lastJobState: null,
      unresolvedUsage: 0,
      usageReviewCount: 0,
      needsReview: 0,
      attentionCount: 0,
      earnings: "unavailable",
    };
    return { agent, finance: null };
  }
}

export async function getAgentRoster(requested: string) {
  const roster = workspaceRoster();
  const selected = requested || (roster.some(row => row.id === "chief-of-staff") ? "chief-of-staff" : roster[0]?.id);
  let directory;
  try { directory = teamDirectory(); }
  catch { directory = null; }
  const detail = selected && roster.some(row => row.id === selected) ? (await summaryFor(selected)).agent : null;
  const agents = roster.map(({ teamChief, ...row }) => {
    const agent = detail?.id === row.id ? detail : row;
    if (row.id === "chief-of-staff") return { ...agent, originalChat: row.originalChat, role: directory?.promoted ? "principal" : "chief" };
    if (teamChief === undefined) return { ...agent, role: "unknown" };
    if (teamChief) return { ...agent, role: "chief" };
    return { ...agent, role: "worker", managerId: directory && (directory.managers.get(row.id) ?? directory.defaultManager) };
  });
  const chiefCreatedAt = roster.find(row => row.id === "chief-of-staff")?.createdAt;
  const { retired, stopped } = workforceRetirementStatus();
  const workforce = workforceGrowth({
    startedAt: chiefCreatedAt ?? null,
    checkedAt: Date.now(),
    agents: [...roster.map((row): WorkforceAgent => ({
      id: row.id,
      state: stopped.has(row.id) && row.state !== "running" ? "paused" as const : row.state === "running" || row.state === "paused" || row.state === "queued" || row.state === "idle"
        ? row.state : "unavailable",
      fresh: row.fresh === true,
      blockers: stopped.has(row.id) ? [...row.blockers, { kind: "pause" as const, reason: "New work is stopped pending resolution of an adverse Retention case." }] : row.blockers,
    })), ...[...retired].map(id => ({
      id, state: "retired" as const, fresh: false, blockers: [],
    }))],
  });
  return { agents, teamChiefs: directory?.teamChiefs ?? [], teamsUnavailable: !directory, workforce };
}

export async function getFleetOverview(): Promise<FleetOverview> {
  const snapshots = await Promise.all(activeAgentIds().map(summaryFor));
  const agents = snapshots.map(({ agent }) => agent);
  const totals = agents.reduce((value, agent) => ({
    count: value.count + 1,
    running: value.running + Number(agent.fresh),
    queued: value.queued + Number(agent.state === "queued"),
    monthTokens: value.monthTokens + agent.monthTokens,
    todayTokens: value.todayTokens + agent.todayTokens,
    callsThisMonth: value.callsThisMonth + agent.callsThisMonth,
  }), { count: 0, running: 0, queued: 0, monthTokens: 0, todayTokens: 0, callsThisMonth: 0 });
  let grossCents = 0;
  let paidCount = 0;
  for (const { finance } of snapshots) {
    if (!finance) {
      return { agents, totals, finances: { grossCents: null, netCents: null, spentCents: null, paidCount: null } };
    }
    grossCents += finance.grossCents;
    paidCount += finance.paidCount;
  }
  let spentCents: number | null = null;
  try {
    spentCents = readFinanceRecords(finance =>
      finance.purchases().reduce((sum, purchase) => sum + (purchase.actualCents ?? 0), 0)) ?? 0;
  } catch {
    spentCents = null;
  }
  return {
    agents,
    totals,
    finances: {
      grossCents,
      netCents: spentCents === null ? null : grossCents - spentCents,
      spentCents,
      paidCount,
    },
  };
}

export async function getAgentDetail(id: string): Promise<AgentDetail | undefined> {
  if (!isAgentId(id)) return undefined;
  try {
    return readAgentSnapshot(id, (db, config, directory) => {
      const { jobs, running, month, monthUsage, todayUsage, allUsage, state, execution, checkedAt } = agentFacts(db);
      const credentials = config.providerChain.map(provider => ({ provider, ...credentialStatus(directory, provider) }));
      const missing = credentials.find(credential => credential.source === "managed" && !credential.configured);
      const { policy, monetaryReason, canAuthorizeWork } = providerCapabilities(config, directory);
      const plan = chatGptStatus();
      const planModel = plan.model;
      const nextProvider = policy.preferred === "chatgpt" && !planModel && policy.monetary?.provider === "openai" &&
        canAuthorizeWork ? "openai" : policy.preferred;
      const model = (provider: ProviderId) => provider === "openrouter" ? OPENROUTER_MODEL : provider === "openai" ? OPENAI_MODEL : planModel;
      const unavailableReason = (provider: ProviderId) => provider !== "chatgpt" ? monetaryReason || null
        : process.env.ARCHIPELAGO_FIXTURE_URL ? "ChatGPT requests are disabled in the local fixture."
        : !plan.connected ? "Connect your ChatGPT account to use its plan."
        : !planModel ? "No eligible account model was recorded." : null;
      const jobProvider = reviewedJobProvider(policy);
      const providers = db.prepare(`SELECT provider, COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        CASE WHEN COUNT(cost_nanos) = COUNT(*) THEN SUM(cost_nanos) ELSE NULL END AS costNanos
        FROM provider_usage WHERE started_at >= ? AND status = 'actual'
        GROUP BY provider ORDER BY provider`).all(month) as AgentDetail["providers"];
      const reader = jobExecutionEvidence(db, id, checkedAt);
      const toView = (job: import("../state/jobs.js").Job): AgentJob => ({
        id: job.id,
        state: job.state,
        trigger: job.trigger,
        prompt: visibleJobPrompt(db, job),
        output: job.output,
        error: job.error,
        dueAt: new Date(job.dueAt).toISOString(),
        ...reader.withAttempts(job),
      });
      return {
        id,
        ...profileIdentity(config),
        state,
        pauses: { ...jobs.pauses(), fleet: fleetPaused() },
        fresh: execution === "fresh", execution,
        providerChain: config.providerChain,
        preferredProvider: policy.preferred,
        nextProvider,
        nextModel: model(nextProvider) ?? undefined,
        nextModelUnavailableReason: unavailableReason(nextProvider),
        nextJob: { provider: jobProvider, model: model(jobProvider), unavailableReason: unavailableReason(jobProvider) },
        connectionCheckedAt: connectionCheckedAt(db, directory, config),
        monthTokens: tokenTotal(monthUsage),
        todayTokens: tokenTotal(todayUsage),
        unresolvedUsage: allUsage.unresolved,
        unattended: canRunUnattended(config),
        ...(policy.monetary?.provider === "openai" ? policy.monetary.budget : {}),
        jobs: jobs.recent().map(toView),
        reviews: jobs.reviews().map(toView),
        usageReviews: usageToReview(db, execution === "fresh" ? running : undefined),
        missingPrimaryKey: !running ? missing?.provider ?? null : null,
        skills: new LearnedSkills(db, false).list(),
        schedules: jobs.schedules(),
        credentials,
        providers,
      };
    });
  } catch {
    return undefined;
  }
}

export async function createLocalAgent(payload: CreateAgentPayload): Promise<{ id: string; name: string }> {
  const approval = payload.proposalApproval;
  if (payload.provider !== "openai" && payload.provider !== "chatgpt" && !process.env.ARCHIPELAGO_FIXTURE_URL) {
    throw new Error("New agents use ChatGPT. Existing OpenRouter agents can continue their work.");
  }
  if (approval && !process.env.ARCHIPELAGO_FIXTURE_URL &&
      approvedModelSpending(loadAgent(agentDirectory("chief-of-staff"))).preferred === "openrouter") {
    throw new Error("This business plan uses a legacy provider. New workers need a plan reviewed under the current spending policy.");
  }
  if (!approval) {
    const { createConfiguredAgent } = await import("../local-config.js");
    await createConfiguredAgent(payload);
    return { id: payload.id, name: payload.name };
  }
  return createWorkerFromApproval(payload, approval);
}
