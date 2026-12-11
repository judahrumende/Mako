import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { withFinance } from "../manual-finance.js";
import { agentDirectory, fleetDirectory } from "../fleet-paths.js";
import { loadAgent, stateFile, type NewAgentInput, type ProviderId } from "../local-config.js";
import { withFleetLock } from "../dispatch-lock.js";
import type { jobAttempts, usageToReview } from "../inference/openrouter.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { approvedModelSpending, reviewedJobProvider } from "../inference/approved-model-spending.js";
import { providerCapabilities } from "../inference/provider-capabilities.js";
import { OPENAI_MODEL } from "../inference/openai-session.js";
import type { LearnedSkills } from "../agent/learned-skills.js";
import { executionStatus, type JobStore } from "../state/jobs.js";
import { fleetPaused } from "../supervisor.js";
import { parseProposalApproval, type ProposalApproval } from "../business-playbook.js";
import { visibleJobPrompt } from "./workspace-reads.js";
import { jobExecutionEvidence } from "./job-execution-evidence.js";

export interface AgentSummary {
  id: string;
  name: string;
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
  state: AgentSummary["state"];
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

export type CreateAgentPayload = NewAgentInput & { proposalApproval?: ProposalApproval };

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
  if (data.proposalApproval === undefined) return base;
  return {
    ...base,
    proposalApproval: parseProposalApproval(data.proposalApproval),
  };
}

function tokenTotal(usage: { inputTokens: number; outputTokens: number }): number {
  return usage.inputTokens + usage.outputTokens;
}

function localAgentIds(): string[] {
  const root = path.join(fleetDirectory(), "agents");
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z][a-z0-9-]{0,31}$/.test(entry.name))
    .map(entry => entry.name)
    .sort();
}

function agentFinances(id: string): AgentFinances | null {
  try {
    const receipts = withFinance(finance => finance.receipts(id));
    return { grossCents: receipts.reduce((sum, receipt) => sum + receipt.amountCents, 0), paidCount: receipts.length };
  } catch {
    return null;
  }
}

async function summaryFor(id: string): Promise<{ agent: AgentSummary; finance: AgentFinances | null }> {
  try {
    const [{ loadAgent, stateFile }, { createDatabase }, { JobStore }, { readUsage, usageToReview }, { connectionCheckedAt, credentialStatus }] = await Promise.all([
      import("../local-config.js"),
      import("../state/database.js"),
      import("../state/jobs.js"),
      import("../inference/openrouter.js"),
      import("../inference/credentials.js"),
    ]);
    const directory = agentDirectory(id);
    const config = loadAgent(directory);
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const running = jobs.running();
      const next = jobs.next();
      const month = new Date();
      month.setUTCDate(1);
      month.setUTCHours(0, 0, 0, 0);
      const monthUsage = readUsage(db.raw, month.toISOString());
      const todayUsage = readUsage(db.raw, new Date().toISOString().slice(0, 10));
      const allUsage = readUsage(db.raw);
      const finance = agentFinances(id);
      const latest = jobs.recent()[0];
      const execution = running ? executionStatus(running) : "inactive";
      const needsReview = jobs.reviews().length;
      const { policy, credential, canAuthorizeWork } = providerCapabilities(config, directory);
      const key = !running ? config.providerChain.map(provider => provider === policy.monetary?.provider && credential
        ? credential : credentialStatus(directory, provider))
        .find(credential => credential.source === "managed" && !credential.configured) : undefined;
      const usageReviewCount = usageToReview(db.raw, execution === "fresh" ? running : undefined).length;
      const attentionCount = needsReview + usageReviewCount +
        Number(key?.source === "managed" && !key.configured);
      const agent: AgentSummary = {
        id,
        name: config.name,
        taskSummary: config.instructions.trim().split(/\r?\n|(?<=[.!?])\s/u, 1)[0]?.slice(0, 96) || null,
        needsKey: key?.source === "managed" && !key.configured,
        state: running ? "running" : jobs.pauseReason() || fleetPaused() ? "paused" : next ? "queued" : "idle",
        fresh: execution === "fresh", execution, lastObservedAt: running?.lastObservedAt ?? null,
        providerChain: config.providerChain,
        preferredProvider: policy.preferred,
        canAuthorizeWork,
        connectionCheckedAt: connectionCheckedAt(db.raw, directory, config),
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
    } finally {
      db.close();
    }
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

export async function getFleetOverview(): Promise<FleetOverview> {
  const snapshots = await Promise.all(localAgentIds().map(summaryFor));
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
    spentCents = withFinance(finance => finance.budget().spentCents);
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
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) return undefined;
  try {
    const [{ canRunUnattended, loadAgent, stateFile }, { createDatabase }, { JobStore }, { readUsage, usageToReview },
      { connectionCheckedAt, credentialStatus }, { LearnedSkills }] = await Promise.all([
      import("../local-config.js"),
      import("../state/database.js"),
      import("../state/jobs.js"),
      import("../inference/openrouter.js"),
      import("../inference/credentials.js"),
      import("../agent/learned-skills.js"),
    ]);
    const directory = agentDirectory(id);
    const config = loadAgent(directory);
    const db = createDatabase(stateFile(directory));
    try {
      const jobs = new JobStore(db.raw);
      const running = jobs.running();
      const next = jobs.next();
      const month = new Date();
      month.setUTCDate(1);
      month.setUTCHours(0, 0, 0, 0);
      const monthUsage = readUsage(db.raw, month.toISOString());
      const todayUsage = readUsage(db.raw, new Date().toISOString().slice(0, 10));
      const allUsage = readUsage(db.raw);
      const state: AgentSummary["state"] = running ? "running" : jobs.pauseReason() || fleetPaused() ? "paused" : next ? "queued" : "idle";
      const checkedAt = Date.now();
      const execution = running ? executionStatus(running, checkedAt) : "inactive";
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
      const providers = db.raw.prepare(`SELECT provider, COUNT(*) AS calls,
        COALESCE(SUM(input_tokens), 0) AS inputTokens,
        COALESCE(SUM(output_tokens), 0) AS outputTokens,
        CASE WHEN COUNT(cost_nanos) = COUNT(*) THEN SUM(cost_nanos) ELSE NULL END AS costNanos
        FROM provider_usage WHERE started_at >= ? AND status = 'actual'
        GROUP BY provider ORDER BY provider`).all(month.toISOString()) as AgentDetail["providers"];
      const reader = jobExecutionEvidence(db.raw, id, checkedAt);
      const toView = (job: import("../state/jobs.js").Job): AgentJob => ({
        id: job.id,
        state: job.state,
        trigger: job.trigger,
        prompt: visibleJobPrompt(db.raw, job),
        output: job.output,
        error: job.error,
        dueAt: new Date(job.dueAt).toISOString(),
        ...reader.withAttempts(job),
      });
      return {
        id,
        name: config.name,
        state,
        fresh: execution === "fresh", execution,
        providerChain: config.providerChain,
        preferredProvider: policy.preferred,
        nextProvider,
        nextModel: model(nextProvider) ?? undefined,
        nextModelUnavailableReason: unavailableReason(nextProvider),
        nextJob: { provider: jobProvider, model: model(jobProvider), unavailableReason: unavailableReason(jobProvider) },
        connectionCheckedAt: connectionCheckedAt(db.raw, directory, config),
        monthTokens: tokenTotal(monthUsage),
        todayTokens: tokenTotal(todayUsage),
        unresolvedUsage: allUsage.unresolved,
        unattended: canRunUnattended(config),
        ...(policy.monetary?.provider === "openai" ? policy.monetary.budget : {}),
        jobs: jobs.recent().map(toView),
        reviews: jobs.reviews().map(toView),
        usageReviews: usageToReview(db.raw, execution === "fresh" ? running : undefined),
        missingPrimaryKey: !running ? missing?.provider ?? null : null,
        skills: new LearnedSkills(db.raw).list(),
        schedules: jobs.schedules(),
        credentials,
        providers,
      };
    } finally {
      db.close();
    }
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
  if (!approval) return createAgentRecord(payload);
  const saved = await withFleetLock(fleetDirectory(), "worker-approval", async () => {
    const alreadyCreated = localAgentIds().some(id => {
      try { return loadAgent(agentDirectory(id)).proposalJobId === approval.jobId; }
      catch { return false; }
    });
    if (alreadyCreated) throw new Error("A worker was already created from this proposal.");
    return createAgentRecord(payload);
  });
  if (!saved) throw new Error("Another worker approval is being saved. Check the workspace before retrying.");
  return saved;
}

async function createAgentRecord(payload: CreateAgentPayload): Promise<{ id: string; name: string }> {
  const { createConfiguredAgent } = await import("../local-config.js");
  const approval = payload.proposalApproval;
  if (approval) (await import("../strict-revenue.js")).checkRevenueExpansion();
  const businessAssignment = approval
    ? (await import("./business-review.js")).businessAssignmentFor(approval, payload.id)
    : undefined;
  const { proposalApproval: _proposalApproval, ...input } = payload;
  async function activity(kind: import("../state/chief-activity.js").ActivityKind) {
    if (!approval) return;
    try {
      const { initializeChiefActivity, recordChiefActivity } = await import("../state/chief-activity.js");
      const database = new Database(stateFile(agentDirectory("chief-of-staff")), { fileMustExist: true, timeout: 100 });
      try {
        initializeChiefActivity(database);
        recordChiefActivity(database, approval.jobId, kind);
      } finally { database.close(); }
    } catch { /* The persisted worker allocation remains the authoritative record. */ }
  }
  try {
    await activity("creating");
    await createConfiguredAgent({ ...input, businessAssignment, proposalJobId: approval?.jobId });
    await activity("created");
    if (businessAssignment) await activity("assigned");
  } catch (error) {
    if (approval) (await import("./growth-service.js")).releaseFailedGrowthWorker(approval.jobId, payload.id);
    await activity("creationFailed");
    throw error;
  }
  return { id: payload.id, name: payload.name };
}
