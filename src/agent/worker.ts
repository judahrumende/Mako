import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { withExecutionSlot, withProviderAccount, withWorkerLock, type WorkerLease } from "../dispatch-lock.js";
import { createDatabase } from "../state/database.js";
import { JobStore, supervisedJobId, type JobState } from "../state/jobs.js";
import { createOpenRouter, InferenceStop, ProviderUnavailable } from "../inference/openrouter.js";
import { createChatGpt, createOpenAi } from "../inference/chatgpt.js";
import { approvedModelSpending, reviewedJobProvider, type ApprovedModelSpending } from "../inference/approved-model-spending.js";
import { openAiStatus } from "../inference/openai-session.js";
import { requireChiefModel, type ChiefModelSelection } from "../inference/chief-models.js";
import { providerOptions } from "./provider.js";
import { runLocalAutomaton } from "./local-loop.js";
import { withProviderKeyAssignment } from "../inference/credentials.js";
import { fleetPaused } from "../supervisor.js";
import { LearnedSkills } from "./learned-skills.js";
import { openWorkspace } from "./workspace.js";
import { pinSkillRole, roleForAgent } from "../skills/role-skills.js";
import { catalogInputs, catalogReport, catalogReportFile } from "../skills/catalog-report.js";
import { reportJobPaymentActive } from "../order-operations.js";
import { chiefPlaybookInstructions, formatBusinessAssignment } from "../business-playbook.js";
import { growthReviewOutput, growthReviewPrompt, growthWorkerActive } from "../dashboard/growth-service.js";
import { initializeChiefActivity, recordChiefActivity, saveResponseDraft } from "../state/chief-activity.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { runConversationTools } from "./conversation-tools.js";
import { delegatedExecutionBlock, delegatedPaymentBlock } from "../dashboard/delegation-service.js";
import { delegatedWorkerTask } from "../dashboard/delegation-records.js";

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
  const directory = agentDirectory(id);
  loadAgent(directory);
  const result = await withWorkerLock(directory, async lease => {
    const config = loadAgent(directory);
    const policy = approvedModelSpending(config);
    if (unattended && (fleetPaused() || !policy.monetary?.automatic)) return { state: "idle" as const };
    return withExecutionSlot(fleetDirectory(), async () => {
      const selection = dashboardRun?.kind === "chief-chat" ? dashboardRun.modelSelection : undefined;
      const runWithProvider = (provider = () => providerOptions(config, directory)) =>
        runClaimedWork(id, directory, config, policy, lease, unattended, dashboardRun, provider);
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
  unattended: boolean, dashboardRun: DashboardRun | undefined, openRouterProvider: () => OpenRouterProvider): Promise<WorkResult> {
    const db = createDatabase(stateFile(directory));
    const abort = new AbortController();
    const stop = () => abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let observationDb: Database.Database | undefined;
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    try {
      const jobs = new JobStore(db.raw);
      const interrupted = jobs.running();
      jobs.recover(lease, config.maxJobRetries);
      if (interrupted) db.setAgentState("sleeping");
      if (unattended && policy.monetary?.provider === "openai" && !openAiStatus().connected) return { state: "idle" as const };
      const now = Date.now();
      if (dashboardRun && (fleetPaused() || jobs.pauseReason() || jobs.reviews().length)) {
        return { state: "idle" as const, error: "Resolve reviews and unpause before running a job." };
      }
      const existing = dashboardRun && jobs.get(supervisedJobId(dashboardRun.requestId, dashboardRun.kind));
      if (existing) {
        if (existing.prompt !== dashboardRun.prompt) throw new Error("This run ID belongs to a different task.");
        if (existing.state !== "queued" || !dashboardRun.kind) return { state: existing.state, jobId: existing.id };
      }
      const job = dashboardRun
        ? jobs.claimDashboardJob(dashboardRun.requestId, dashboardRun.prompt, now, now + config.maxJobMs, dashboardRun.kind)
        : jobs.claim(now, now + config.maxJobMs, true);
      if (!job) return { state: "idle" as const };
      let visibleDraft = "";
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
      let delegatedTask: string | undefined;
      const active = () => {
        if (Date.now() >= deadline) throw new InferenceStop("limit", "Job chain active time limit reached.");
        if (!reportJobPaymentActive(id, job.id)) throw new InferenceStop("limit", "The report payment is reversed or needs settlement review.");
        if (config.businessAssignment && !growthWorkerActive(id)) {
          throw new InferenceStop("limit", "The assigned funded work ended or its payment or allocation needs review.");
        }
        if (delegatedTask !== undefined) {
          const reason = delegatedPaymentBlock(id, delegatedTask);
          if (reason) throw new InferenceStop("limit", reason);
        }
        if (abort.signal.aborted || jobs.pauseReason() || ((unattended || dashboardRun) && fleetPaused())) {
          throw new InferenceStop("limit", "Worker stopped or agent paused.");
        }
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
        const jobBudget = { maxCalls: config.maxTurns, maxTokens: config.maxJobTokens, used: () => jobs.usage(job.id) };
        const fileWork = dashboardRun?.kind && fileWorkScope(db.raw, job.id);
        if (fileWork && fileWork.agentId !== id) throw new InferenceStop("auth", "Conversation workspace does not belong to this agent.");
        delegatedTask = dashboardRun?.kind === "worker-chat" ? delegatedWorkerTask(db.raw, job.id) : undefined;
        if (delegatedTask !== undefined) {
          const reason = delegatedExecutionBlock(id, db.raw, delegatedTask);
          if (reason) throw new InferenceStop("budget", reason);
        }
        let activityAvailable = true;
        try { initializeChiefActivity(db.raw); } catch { activityAvailable = false; }
        let lastDraftAt = 0;
        const onText = activityAvailable && dashboardRun ? (delta: string) => {
          const firstText = !visibleDraft.trim();
          visibleDraft = (visibleDraft + delta).slice(0, 24_000);
          if (!visibleDraft.trim()) return;
          const now = Date.now();
          if (lastDraftAt && now - lastDraftAt < 120) return;
          lastDraftAt = now;
          try {
            saveResponseDraft(db.raw, job.id, visibleDraft);
            if (firstText) recordChiefActivity(db.raw, job.id, "writing");
          } catch { /* Do not interrupt an accounted inference request for display telemetry. */ }
        } : undefined;
        const selection = dashboardRun?.kind === "chief-chat" ? dashboardRun.modelSelection : undefined;
        if (selection) {
          if (id !== "chief-of-staff") throw new InferenceStop("auth", "Model selection is available only for Chief conversations.");
          requireChiefModel(selection, config, directory);
        }
        const reviewedJob = dashboardRun && !dashboardRun.kind;
        const boundedWork = Boolean(fileWork || !dashboardRun || reviewedJob && policy.monetary);
        const providerId = selection?.provider ?? (reviewedJob ? reviewedJobProvider(policy) : boundedWork ? policy.monetary?.provider : policy.preferred);
        if (!providerId || boundedWork && providerId === "chatgpt") {
          throw new InferenceStop("budget", "Workspace file work requires a provider with an approved monetary request limit. ChatGPT plan charges cannot be reserved.");
        }
        if (fileWork && !process.env.ARCHIPELAGO_FIXTURE_URL && !config.unattended) {
          throw new InferenceStop("budget", "Approve a request spending ceiling with archipelago unattended before enabling workspace file work.");
        }
        const inferenceOptions = { db: db.raw, ...config, jobId: job.id, signal: abort.signal, jobBudget, onText };
        if (providerId !== "openrouter" && process.env.ARCHIPELAGO_FIXTURE_URL) {
          throw new InferenceStop("auth", "OpenAI inference is unavailable in fixture mode.");
        }
        const paid = policy.monetary?.provider === "openai" ? policy.monetary : undefined;
        const inference = providerId === "openai" ? (() => {
          if (!paid || paid.budget.maxRequestNanos <= 0) throw new InferenceStop("budget", "No approved OpenAI API spending limit.");
          if (!openAiStatus().connected) throw new InferenceStop("auth", "Connect the capped OpenAI API backup in Settings.");
          return createOpenAi(inferenceOptions, paid.budget);
        })() : providerId === "chatgpt" ? (() => {
          const primary = createChatGpt({ ...inferenceOptions, requestedModel: selection?.model });
          if (selection || boundedWork || !paid?.automatic) return primary;
          return {
            ...primary,
            async chat(...args: Parameters<typeof primary.chat>) {
              try {
                return await primary.chat(...args);
              } catch (error) {
                if (!(error instanceof ProviderUnavailable) || !openAiStatus().connected) throw error;
                active();
                return createOpenAi(inferenceOptions, paid.budget, error.message).chat(...args);
              }
            },
          };
        })() :
          createOpenRouter({ ...inferenceOptions, ...openRouterProvider(),
            boundRequestCost: Boolean(fileWork),
            requestCeilingNanos: (unattended || fileWork) && config.unattended ? config.unattended.maxRequestNanos : undefined });
        if (fileWork) {
          const output = await runConversationTools({
            db: db.raw, jobId: job.id, scope: fileWork, name: config.name,
            instructions: [
              config.instructions,
              id === "chief-of-staff" ? chiefPlaybookInstructions(providerId) : "",
              config.businessAssignment?.procedure,
            ].filter(Boolean).join("\n\n"),
            prompt: job.prompt, workspace,
            readOnlyFiles: assignment?.catalogReportSchedule ? [...catalogInputs, catalogReportFile] : [],
            inference, runner: { provider: providerId, model: inference.getDefaultModel() },
            authorizedProviders: config.providerChain,
            active, beforeEffect: () => jobs.markEffect(job),
            clearDraft: () => {
              if (!visibleDraft) return;
              visibleDraft = "";
              lastDraftAt = 0;
              try { saveResponseDraft(db.raw, job.id, ""); } catch { /* Display telemetry only. */ }
            },
            activity: kind => recordChiefActivity(db.raw, job.id, kind),
            checkpoint: (requestId, checkpoint) => jobs.saveCheckpoint(job, requestId, checkpoint),
          });
          jobs.complete(job, output);
          return { state: "succeeded", jobId: job.id };
        }
        const task = report && assignment ? `verified-report:${assignment.business}:${assignment.role}:${schedule}` : schedule;
        const skills = task ? new LearnedSkills(db.raw) : undefined;
        const skillTask = task && skills ? { task, skill: skills.pin(job.id, task) } : undefined;
        await runLocalAutomaton({
          ...config,
          instructions: [
            config.instructions,
            id === "chief-of-staff" ? chiefPlaybookInstructions(policy.monetary?.provider ?? policy.preferred) : "",
            config.businessAssignment ? formatBusinessAssignment(config.businessAssignment, policy.monetary?.provider ?? policy.preferred) : "",
          ].filter(Boolean).join("\n\n"),
          db, inference, prompt: job.prompt, workspace, skillTask,
          role: !dashboardRun && assignment ? { fleet, assignment } : undefined, catalogReport: !!report, draftOnly: !!dashboardRun,
          purchaseContext: { agent: id, jobId: job.id },
          activity: kind => {
            if (!activityAvailable) return;
            try { recordChiefActivity(db.raw, job.id, kind); } catch { activityAvailable = false; }
          },
          active, beforeEffect: () => jobs.markEffect(job), checkpoint: jobs.checkpoint(job.id),
          saveProgress: progress => {
            if (progress.kind === "done") {
              const artifact = progress.skillDraft?.artifact ?? skillTask?.skill?.artifact;
              const writtenFiles = progress.writtenFiles ?? [];
              const verified = report ? report.verifies(writtenFiles) : hasVerifiedArtifact(workspace, artifact, writtenFiles);
              if (report && !verified) throw new InferenceStop("limit", "The supplier report did not match the approved catalog inputs.");
              if (task) skills?.finish(job.id, task, progress.skillDraft, verified, report?.fingerprint);
              jobs.complete(job, progress.output, task || dashboardRun ? undefined : progress.continuation);
            } else {
              const { kind, requestId, ...checkpoint } = progress;
              jobs.saveCheckpoint(job, requestId, checkpoint);
            }
          },
        });
        return { state: "succeeded" as const, jobId: job.id };
      } catch (error) {
        const kind = error instanceof InferenceStop ? error.kind : "internal";
        const description = error instanceof InferenceStop ? error.message : "Worker stopped on a local error.";
        const fleetStop = unattended && fleetPaused();
        const action = jobs.pauseReason() || kind === "auth" || kind === "budget" || kind === "usage"
          ? "pause" : Date.now() < deadline && (kind === "transport" || abort.signal.aborted) ? "retry" : "fail";
        const state = jobs.interrupt(job, description, dashboardRun ? "fail" : fleetStop && action === "fail" ? "retry" : action, config.maxJobRetries);
        if (unattended && (state === "needs_review" || action === "pause")) {
          console.error(`Agent ${id} needs attention (${job.id}): ${description}`);
        }
        return { state, jobId: job.id, error: description };
      } finally {
        clearInterval(heartbeat);
        if (dashboardRun && visibleDraft.trim()) {
          try {
            if (jobs.get(job.id)?.output) {
              db.raw.prepare("DELETE FROM chief_response_draft WHERE job_id=?").run(job.id);
            } else {
              saveResponseDraft(db.raw, job.id, visibleDraft);
            }
          } catch { /* Display telemetry must not affect the job's authoritative outcome. */ }
        }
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
