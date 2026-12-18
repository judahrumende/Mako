import { workerRetired } from "../worker-retirement-state.js";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { executionCapacity, withExecutionSlot, withProviderAccount, withWorkerLock, type WorkerLease } from "../dispatch-lock.js";
import { createDatabase } from "../state/database.js";
import { JobStore, supervisedJobId, type JobState } from "../state/jobs.js";
import { InferenceStop, ResourceWait } from "../inference/client.js";
import { cooldownUntil, recordCooldown } from "../inference/provider-cooldown.js";
import { RequestCeilingExceeded } from "../inference/chatgpt.js";
import { MandateError, requireMandate } from "../operating-mandate.js";
import { approvedModelSpending, type ApprovedModelSpending } from "../inference/approved-model-spending.js";
import { openAiStatus } from "../inference/openai-session.js";
import { type ChiefModelSelection } from "../inference/chief-models.js";
import { providerOptions } from "./provider.js";
import { runLocalAutomaton, runTextDraft } from "./local-loop.js";
import { executionMode, executionProvider, admittedInference, type Dispatch } from "./execution-mode.js";
import { withProviderKeyAssignment } from "../inference/credentials.js";
import { connectivity, OnlineWorkPaused } from "../state/connectivity.js";
import { fleetPaused, requireExecutionHost } from "../state/fleet-state.js";
import { isChief, transferredQueueRevision, tryTeamClaim, workerResponsibility } from "../team-ownership.js";
import { LearnedSkills } from "./learned-skills.js";
import { openWorkspace } from "./workspace.js";
import { pinSkillRole, roleForAgent } from "../skills/role-skills.js";
import { catalogInputs, catalogReport, catalogReportFile } from "../skills/catalog-report.js";
import { reportJobExecutionBlock } from "../order-operations.js";
import { jobInstructions } from "./draft-context.js";
import { incomingReviewPrompt } from "../sales.js";
import { growthReviewOutput, growthReviewPrompt, growthWorkerActive } from "../commerce/growth-service.js";
import { ObjectivePaused, requireObjectiveReview } from "../commerce/objectives.js";
import { JobActivity } from "../state/chief-activity.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { closeBrowserForJob } from "../browser/agent-browser.js";
import { runConversationTools } from "./conversation-tools.js";
import { delegatedExecutionBlock, delegatedPaymentBlock } from "../conversations/delegation-service.js";
import { delegatedWorkerTask } from "../conversations/delegation-records.js";

function hasVerifiedArtifact(workspace: string, artifact: string | undefined, writtenFiles: string[]): boolean {
  if (!artifact || !writtenFiles.includes(artifact)) return false;
  try {
    return openWorkspace(workspace).read(artifact).trim().length > 0;
  } catch {
    return false;
  }
}

type OpenRouterProvider = ReturnType<typeof providerOptions>;

async function withOpenRouterAdmission(id: string, config: ReturnType<typeof loadAgent>, directory: string,
  run: (provider: () => OpenRouterProvider) => Promise<WorkResult>): Promise<WorkResult> {
  let provider: OpenRouterProvider;
  try {
    provider = providerOptions(config, directory);
  } catch (error) {
    return run(() => { throw error; });
  }
  if (!provider.verifyCap || !provider.apiKey) return run(() => provider);
  return await withProviderKeyAssignment(id, provider.apiKey, assign => run(() => {
    assign();
    return provider;
  })) ?? { state: "busy", error: "Provider key is in use. No new job started." };
}

type DashboardRun = { requestId: string; prompt: string } & (
  { kind?: undefined } | { kind: "worker-chat" } | { kind: "chief-chat"; modelSelection?: ChiefModelSelection }
);

type WorkResult = {
  state: JobState | "idle" | "busy"; jobId?: string; error?: string;
};

export async function work(id: string, unattended = false, dashboardRun?: DashboardRun): Promise<WorkResult> {
  requireExecutionHost();
  if (workerRetired(id)) return { state: "idle", error: "Worker retired." };
  const dispatch: Dispatch = dashboardRun?.kind ? dashboardRun
    : dashboardRun ? { ...dashboardRun, kind: "dashboard" } : { kind: "queue" };
  const directory = agentDirectory(id);
  loadAgent(directory);
  const result = await withWorkerLock(directory, async lease => {
    const config = loadAgent(directory);
    const policy = approvedModelSpending(config);
    if ((dispatch.kind === "queue" && fleetPaused()) || (unattended && !policy.monetary?.automatic)) return { state: "idle" as const };
    return withExecutionSlot(fleetDirectory(), async () => {
      const selection = dispatch.kind === "chief-chat" ? dispatch.modelSelection : undefined;
      const runWithProvider = (provider = () => providerOptions(config, directory)) =>
        runClaimedWork(id, directory, config, policy, lease, unattended, dispatch, provider);
      const run = () => (selection?.provider ?? policy.preferred) === "openrouter"
        ? withOpenRouterAdmission(id, config, directory, runWithProvider)
        : runWithProvider();
      const usesSharedAccount = policy.preferred !== "openrouter" ||
        selection?.provider === "chatgpt";
      return usesSharedAccount ? withProviderAccount(fleetDirectory(), "read", run) : run();
    });
  });
  return result ?? { state: "busy" };
}

async function runClaimedWork(id: string, directory: string, config: ReturnType<typeof loadAgent>, policy: ApprovedModelSpending, lease: WorkerLease,
  unattended: boolean, dispatch: Dispatch, openRouterProvider: () => OpenRouterProvider): Promise<WorkResult> {
    const db = createDatabase(stateFile(directory));
    const abort = new AbortController();
    const stop = () => abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let observationDb: Database.Database | undefined;
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    try {
      const jobs = new JobStore(db.raw, false);
      const interrupted = jobs.running();
      jobs.recover(lease, config.maxJobRetries);
      if (interrupted) db.setAgentState("sleeping");
      const offline = connectivity();
      if (!offline && unattended && policy.monetary?.provider === "openai" && !openAiStatus().connected) return { state: "idle" as const };
      const now = Date.now();
      const supervised = dispatch.kind !== "queue";
      if (!supervised && fleetPaused()) return { state: "idle" };
      if (offline && (supervised || id !== "chief-of-staff")) {
        return { state: "idle", error: "Online work is paused. Check Home or Live." };
      }
      const supervisedId = dispatch.kind !== "queue" ? supervisedJobId(dispatch.requestId, dispatch.kind) : undefined;
      const fileWork = supervisedId && dispatch.kind !== "dashboard" ? fileWorkScope(db.raw, supervisedId) : undefined;
      const mode = executionMode(dispatch, fileWork, supervisedId && jobs.fallbackReason(supervisedId));
      const provider = executionProvider(policy, mode);
      const existing = supervisedId && jobs.get(supervisedId);
      if (!offline && (!existing || existing.state === "queued") && provider && cooldownUntil(provider, id) > now) {
        return { state: "busy", error: "Waiting for the provider rate limit to reset." };
      }
      const workerJobId = dispatch.kind === "worker-chat" && !isChief(id, config) ? supervisedId : undefined;
      const delegatedTask = workerJobId ? delegatedWorkerTask(db.raw, workerJobId) : undefined;
      const currentAssignment = (jobId: string, firstAttempt: boolean) => {
        if (delegatedTask?.sender !== "Chief of Staff") return true;
        const current = workerResponsibility(id);
        if (delegatedTask.teamRevision === current.revision && (delegatedTask.managerId ?? "chief-of-staff") === current.managerId) return true;
        return firstAttempt && transferredQueueRevision(id, jobId, delegatedTask.delegationId) === current.revision;
      };
      const claimJob = () => {
        if (offline) return jobs.claimLocalReview(growthReviewPrompt, now, now + config.maxJobMs);
        const ceiling = policy.monetary?.provider === "openai" ? policy.monetary.budget.maxRequestNanos : undefined;
        return dispatch.kind === "queue"
          ? jobs.claimQueued(now, now + config.maxJobMs, ceiling)
          : jobs.claimDashboardJob(dispatch.requestId, dispatch.prompt, now, now + config.maxJobMs, dispatch.kind, { kind: "worker", fleetPaused: fleetPaused() });
      };
      const claim = !isChief(id, config) ? tryTeamClaim(() => {
        if (workerRetired(id)) return;
        if (workerJobId && delegatedTask?.sender === "Chief of Staff") {
          const queued = jobs.get(workerJobId);
          if (queued?.state === "queued" && !queued.attempts && !queued.effectStarted && !currentAssignment(workerJobId, true)) return;
        }
        return claimJob();
      }) : claimJob();
      if (claim === "busy") return { state: "busy" };
      if (!claim) return { state: "idle", error: "Worker responsibility changed. Waiting for the current Chief's handover." };
      if (claim.kind === "blocked") return claim.reason === "owner-review"
        ? { state: "idle", error: "Resolve reviews and unpause before running a job." } : { state: "idle" };
      if (claim.kind === "replay") return { state: claim.job.state, jobId: claim.job.id };
      const { job } = claim;
      const objective = job.id.startsWith("objective-");
      let activity: JobActivity | undefined;
      try {
        observationDb = new Database(stateFile(directory), { fileMustExist: true, timeout: 0 });
        const observationJobs = new JobStore(observationDb, false);
        heartbeat = setInterval(() => {
          try { observationJobs.observe(job); } catch { /* Missing telemetry must not change execution. */ }
        }, 5_000);
        heartbeat.unref();
      } catch { /* Execution does not depend on telemetry availability. */ }
      const deadline = job.leaseUntil ?? now;
      timer = setTimeout(stop, Math.max(0, deadline - Date.now()));
      db.setAgentState("running");
      const active = () => {
        if (Date.now() >= deadline) throw new InferenceStop("limit", "Job chain active time limit reached.");
        if (abort.signal.aborted || jobs.pauseReason() || fleetPaused() || workerRetired(id)) {
          throw new InferenceStop("limit", "Worker stopped or agent paused.");
        }
        try {
          const reportBlock = reportJobExecutionBlock(id, job.id);
          if (reportBlock) throw new InferenceStop("limit", reportBlock);
          if (delegatedTask !== undefined) requireMandate("manageTeams");
        } catch (error) {
          if (error instanceof MandateError) throw new InferenceStop("auth", error.message);
          throw error;
        }
        if (config.businessAssignment && !growthWorkerActive(id)) {
          throw new InferenceStop("limit", "The assigned funded work ended or its payment or allocation needs review.");
        }
        if (delegatedTask !== undefined) {
          if (!currentAssignment(job.id, job.attempts === 1)) {
            throw new InferenceStop("auth", "Worker responsibility changed. The current Chief must review the assignment.");
          }
          const reason = delegatedPaymentBlock(id, delegatedTask.text);
          if (reason) throw new InferenceStop("limit", reason);
        }
      };
      const beforeEffect = () => {
        active();
        jobs.markEffect(job);
      };
      try {
        active();
        if (id === "chief-of-staff" && job.id.startsWith("sales-") && job.prompt === growthReviewPrompt &&
            !job.effectStarted) {
          jobs.complete(job, growthReviewOutput());
          return { state: "succeeded" as const, jobId: job.id };
        }
        const schedule = jobs.scheduleFor(job.id);
        const workspace = path.join(directory, "workspace");
        const fleet = fleetDirectory();
        const assignment = roleForAgent(fleet, id);
        const report = schedule && assignment?.catalogReportSchedule === schedule
          ? catalogReport(openWorkspace(workspace)) : undefined;
        if (!pinSkillRole(db.raw, job.id, assignment, report?.fingerprint)) {
          throw new InferenceStop("auth", "The job's approved skills or catalog inputs changed. Restore them or resolve the job before continuing.");
        }
        const review = objective ? requireObjectiveReview(db.raw, id, job.id) : undefined;
        const incoming = id === "chief-of-staff" && job.trigger === "message" && job.id.startsWith("sales-");
        const prompt = incoming ? incomingReviewPrompt(job.id, job.prompt) : review?.prompt ?? job.prompt;
        if (!prompt) throw new InferenceStop("limit", "The incoming sales record is unavailable or contact was withdrawn.");
        const jobBudget = { maxCalls: objective || incoming ? 1 : config.maxTurns, maxTokens: config.maxJobTokens, used: () => jobs.usage(job.id) };
        if (fileWork && fileWork.agentId !== id) throw new InferenceStop("auth", "Conversation workspace does not belong to this agent.");
        if (delegatedTask !== undefined) {
          const reason = delegatedExecutionBlock(id, db.raw, delegatedTask.text);
          if (reason) throw new InferenceStop("budget", reason);
        }
        const jobActivity = activity = new JobActivity(db.raw, job.id);
        const { inference, providerId } = admittedInference({ id, directory, config, policy, mode, unattended, openRouterProvider, active, reviewLimit: review?.limit,
          recordFallback: reason => jobs.recordFallback(job, reason),
          request: { db: db.raw, ...config, jobId: job.id, signal: abort.signal, jobBudget,
            beforeDispatch: provider => {
              active();
              if (incoming && incomingReviewPrompt(job.id, job.prompt) !== prompt) {
                throw new InferenceStop("limit", "The incoming sales record or permission changed before review.");
              }
              if (review) {
                const current = requireObjectiveReview(db.raw, id, job.id);
                if (current.prompt !== prompt) throw new InferenceStop("limit", "Objective evidence changed before dispatch.");
                if (current.limit < review.limit) throw new ResourceWait("Objective allowance changed before dispatch.");
              }
              const capacity = executionCapacity(fleet);
              if (!capacity.limit) throw new ResourceWait(capacity.reason ?? "Waiting for host capacity.");
              if (cooldownUntil(provider, id) > Date.now()) {
                throw new ResourceWait("Waiting for the provider rate limit to reset.");
              }
            },
            rateLimited: (provider, response) => recordCooldown(provider, id, response),
            onText: jobActivity.textStream(supervised) } });
        if (mode.kind === "conversation") {
          const output = await runConversationTools({
            db: db.raw, jobId: job.id, scope: mode.scope, name: config.name,
            instructions: jobInstructions(id, config, providerId, "conversation"),
            prompt: job.prompt, workspace,
            readOnlyFiles: assignment?.catalogReportSchedule ? [...catalogInputs, catalogReportFile] : [],
            inference, runner: { provider: providerId, model: inference.getDefaultModel() },
            authorizedProviders: config.providerChain,
            active, beforeEffect,
            clearDraft: jobActivity.clearDraft,
            activity: jobActivity.record,
            checkpoint: (requestId, checkpoint) => jobs.saveCheckpoint(job, requestId, checkpoint, "collected-helpers"),
          });
          jobs.complete(job, output);
          return { state: "succeeded", jobId: job.id };
        }
        const task = report && assignment ? `verified-report:${assignment.business}:${assignment.role}:${schedule}` : schedule;
        const skills = task ? new LearnedSkills(db.raw, false) : undefined;
        const skillTask = task && skills ? { task, skill: skills.pin(job.id, task) } : undefined;
        const execute = mode.kind === "queue" && !objective && !incoming ? runLocalAutomaton : runTextDraft;
        await execute({
          ...config,
          instructions: jobInstructions(id, config, policy.monetary?.provider ?? policy.preferred),
          db, inference, prompt, workspace, skillTask,
          role: mode.kind === "queue" && assignment ? { fleet, assignment } : undefined, catalogReport: !!report,
          purchaseContext: { agent: id, jobId: job.id },
          browserScope: { agentId: id, jobId: job.id },
          activity: jobActivity.recordBestEffort,
          active, beforeEffect, checkpoint: jobs.checkpoint(job.id),
          saveProgress: progress => {
            if (progress.kind === "done") {
              const artifact = progress.skillDraft?.artifact ?? skillTask?.skill?.artifact;
              const writtenFiles = progress.writtenFiles ?? [];
              const verified = report ? report.verifies(writtenFiles) : hasVerifiedArtifact(workspace, artifact, writtenFiles);
              if (report && !verified) throw new InferenceStop("limit", "The supplier report did not match the approved catalog inputs.");
              if (task) skills?.finish(job.id, task, progress.skillDraft, verified, report?.fingerprint);
              const output = incoming ? `Draft review only. No message was sent.\n${progress.output}` : progress.output;
              jobs.complete(job, output, task || supervised ? undefined : progress.continuation);
            } else {
              const { kind, requestId, ...checkpoint } = progress;
              jobs.saveCheckpoint(job, requestId, checkpoint);
            }
          },
        });
        return { state: "succeeded" as const, jobId: job.id };
      } catch (error) {
        const kind = error instanceof InferenceStop ? error.kind : "internal";
        const description = error instanceof InferenceStop || error instanceof OnlineWorkPaused ? error.message : "Worker stopped on a local error.";
        const lostConnection = error instanceof OnlineWorkPaused || kind === "transport" && connectivity();
        const waiting = error instanceof ResourceWait;
        const throttled = error instanceof InferenceStop && error.reason === "definitive-throttle";
        const action = dispatch.kind === "dashboard" ? "fail" : lostConnection ? "hold"
          : waiting ? "defer" : supervised ? "fail"
          : objective && throttled && jobs.usage(job.id).calls === 0 ? "defer"
          : objective && (throttled || error instanceof RequestCeilingExceeded) ? "fail"
          : throttled ? "retry"
          : kind === "auth" || kind === "budget" || kind === "usage"
          ? "pause" : error instanceof ObjectivePaused || fleetPaused() || jobs.pauseReason() ? "hold"
          : Date.now() < deadline && (kind === "transport" || abort.signal.aborted) ? "retry" : "fail";
        const state = jobs.interrupt(job, { description, kind: error instanceof InferenceStop ? error.reason ?? error.kind : "internal",
          requiredNanos: waiting ? error.requiredNanos : undefined }, action, config.maxJobRetries);
        if (unattended && (state === "needs_review" || action === "pause")) {
          console.error(`Agent ${id} needs attention (${job.id}): ${description}`);
        }
        return { state, jobId: job.id, error: description };
      } finally {
        await closeBrowserForJob({ agentId: id, jobId: job.id });
        clearInterval(heartbeat);
        activity?.finish(() => Boolean(jobs.get(job.id)?.output));
        db.setAgentState("sleeping");
      }
    } finally {
      process.removeListener("SIGTERM", stop);
      process.removeListener("SIGINT", stop);
      clearTimeout(timer);
      clearInterval(heartbeat);
      observationDb?.close();
      db.close();
    }
}
