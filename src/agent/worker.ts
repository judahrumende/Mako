import { checkReview, reviewPrefix, type ReviewAuthority } from "../conversations/command-execution.js";
import { minimiseEvidence } from "../conversations/command-evidence.js";
import { managedAgent } from "../commerce/managed-agent.js";
import { commercialJobAllowed } from "../commerce/team-dispatch.js";
import {partitionJobPolicy,partitionJobAllowed} from "../commerce/business-partitions.js";
import { businessWorkAllowed, startBusinessWork, renewBusinessWork, completeBusinessWork, type WorkClaim } from "../commerce/work-claims.js";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { withExecutionSlot, withProviderAccount, withWorkerLock, type WorkerLease } from "../dispatch-lock.js";
import { createDatabase } from "../state/database.js";
import { JobStore, jobWorkerHeartbeatMs, type JobState } from "../state/jobs.js";
import { InferenceStop } from "../inference/client.js";
import { approvedModelSpending, type ApprovedModelSpending } from "../inference/approved-model-spending.js";
import { openAiStatus } from "../inference/openai-session.js";
import { type ChiefModelSelection } from "../inference/chief-models.js";
import { providerOptions } from "./provider.js";
import { runLocalAutomaton, runTextDraft } from "./local-loop.js";
import { executionMode, admittedInference, type Dispatch } from "./execution-mode.js";
import { withProviderKeyAssignment } from "../inference/credentials.js";
import { fleetPaused } from "../state/fleet-state.js";
import { LearnedSkills } from "./learned-skills.js";
import { openWorkspace } from "./workspace.js";
import { activeSharedLearning, recordSharedOutcome, sharedLearningCommand } from "../skills/shared-learning.js";
import { resolveJobSkillRole, roleForAgent, markJobSkillViewed } from "../skills/role-skills.js";
import { assertBusinessStackPins, businessStackAssignment } from "../skills/business-stack.js";
import {caseJobRole} from "../commerce/universal-dispatch.js";
import {hasCaseJob,currentCaseBinding} from "../commerce/universal-case-authority.js";
import { activeRoleLearning, recordCatalogLearning, roleLearningList, roleLearningReview, roleLearningTargets, unsafeLearnedDraft } from "../skills/role-learning.js";
import { catalogInputs, catalogReport, catalogReportFile } from "../skills/catalog-report.js";
import { reportJobPaymentActive } from "../order-operations.js";
import { chiefPlaybookInstructions, formatBusinessAssignment } from "../business-playbook.js";
import { pinnedChiefConstitutionPrompt } from "../commerce/chief-constitution.js";
import { growthWorkerActive } from "../commerce/growth-service.js";
import { queuedGrowthReviewOutput } from "../commerce/growth-review.js";
import { JobActivity } from "../state/chief-activity.js";
import { fileWorkScope } from "../state/conversation-files.js";
import { runConversationTools } from "./conversation-tools.js";
import { delegatedExecutionBlock, delegatedPaymentBlock } from "../conversations/delegation-service.js";
import { delegatedWorkerTask } from "../conversations/delegation-records.js";
import { runtimeHostSession, type HostLeaseSession } from "../continuity/host-coordinator.js";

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
  { kind?: undefined } | { kind: "worker-chat" } | { kind: "chief-chat"; modelSelection?: ChiefModelSelection; reviewAuthority?: ReviewAuthority }
);

type WorkResult = {
  state: JobState | "idle" | "busy"; jobId?: string; error?: string;
};

export async function work(id: string, unattended = false, dashboardRun?: DashboardRun): Promise<WorkResult> {
  const dispatch: Dispatch = dashboardRun?.kind ? dashboardRun
    : dashboardRun ? { ...dashboardRun, kind: "dashboard" } : { kind: "queue" };
  const directory = agentDirectory(id);
  loadAgent(directory);
  let hostSession: HostLeaseSession | undefined;
  try {
    hostSession = await runtimeHostSession();
    hostSession?.assertCurrent();
  } catch {
    return { state: "idle", error: "The coordinator cannot confirm this host epoch. New work and effects are paused." };
  }
  const result = await withWorkerLock(directory, async lease => {
    const config = loadAgent(directory);
    const policy = approvedModelSpending(config);
    if (unattended && (fleetPaused() || !policy.monetary?.automatic)) return { state: "idle" as const };
    return withExecutionSlot(fleetDirectory(), async () => {
      const selection = dispatch.kind === "chief-chat" ? dispatch.modelSelection : undefined;
      const runWithProvider = (provider = () => providerOptions(config, directory)) =>
        runClaimedWork(id, directory, config, policy, lease, unattended, dispatch, provider, hostSession);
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
  unattended: boolean, dispatch: Dispatch, openRouterProvider: () => OpenRouterProvider, hostSession?: HostLeaseSession): Promise<WorkResult> {
    let hostAuthorityLost = false;
    let hostEpoch: number | undefined;
    const hostCurrent = () => {
      try {
        const current = hostSession?.assertCurrent();
        if (hostEpoch !== undefined && current !== hostEpoch) {
          hostAuthorityLost = true;
          return false;
        }
        return true;
      } catch {
        hostAuthorityLost = true;
        return false;
      }
    };
    if (!hostCurrent()) return { state: "idle", error: "The coordinator cannot confirm this host epoch. New work and effects are paused." };
    hostEpoch = hostSession?.epoch ?? undefined;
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
      if (!hostCurrent()) return { state: "idle", error: "The host epoch changed before the job could be claimed." };
      const interrupted = jobs.running();
      jobs.recover(lease, config.maxJobRetries);
      if (interrupted) db.setAgentState("sleeping");
      if (unattended && policy.monetary?.provider === "openai" && !openAiStatus().connected) return { state: "idle" as const };
      const next = dispatch.kind === "queue" ? jobs.next(false) : undefined;
      if (id === "chief-of-staff" && next?.id.startsWith("growth-review-") &&
          (fleetPaused() || jobs.reviews().length)) return { state: "idle" as const };
      const now = Date.now();
      const supervised = dispatch.kind !== "queue";
      const claim = dispatch.kind === "queue"
        ? jobs.claimQueued(now, now + config.maxJobMs)
        : jobs.claimDashboardJob(dispatch.requestId, dispatch.prompt, now, now + config.maxJobMs, dispatch.kind, { kind: "worker", fleetPaused: fleetPaused() });
      if (claim.kind === "blocked") return claim.reason === "owner-review"
        ? { state: "idle", error: "Resolve reviews and unpause before running a job." } : { state: "idle" };
      if (claim.kind === "replay") return { state: claim.job.state, jobId: claim.job.id };
      const { job } = claim;
      const venture = job.id.startsWith("commercial-venture-");
      const businessWork = job.id.startsWith("commercial-work-");
      const scopedCase=hasCaseJob(job.id);
      let workClaim:WorkClaim|undefined;
      let renewedAt=0;
      const commercial = venture || /^commercial-(team|chief)-/.test(job.id);
      let activity: JobActivity | undefined;
      try {
        observationDb = new Database(stateFile(directory), { fileMustExist: true, timeout: 0 });
        const observationJobs = new JobStore(observationDb, false);
        heartbeat = setInterval(() => {
          try {
            if (!hostCurrent()) { clearInterval(heartbeat); return; }
            observationJobs.observe(job);
          } catch { /* Missing telemetry must not change execution. */ }
        }, jobWorkerHeartbeatMs);
        heartbeat.unref();
      } catch { /* Execution does not depend on telemetry availability. */ }
      const deadline = job.leaseUntil ?? now;
      timer = setTimeout(stop, Math.max(0, deadline - Date.now()));
      if (!hostCurrent()) return { state: "idle", jobId: job.id, error: "The host epoch changed before execution started." };
      db.setAgentState("running");
      let delegatedTask: string | undefined;
      let stackAssignment: ReturnType<typeof businessStackAssignment>;
      const review = job.id.startsWith(reviewPrefix);
      const active = () => {
        if (review) checkReview(db.raw, job.id, dispatch.kind === "chief-chat" ? dispatch.reviewAuthority : undefined);
        if (!hostCurrent()) throw new InferenceStop("transport", "The coordinator cannot confirm this host epoch. The job is left for recovery.");
        if (managedAgent(id) && !businessWork)
          throw new InferenceStop("auth", "Managed Agents may run only their scoped Business work.");
        if(scopedCase && !currentCaseBinding(job.id))
          throw new InferenceStop("limit","The Business case or approved role changed.");
        if (businessWork) {
          const now=Date.now();
          if (!partitionJobAllowed(id,job.id)) throw new InferenceStop("limit","Partition authority or settlement changed.");
          if (!businessWorkAllowed(id,job.id,now)) throw new InferenceStop("limit","Business work ownership or authority changed.");
          if (workClaim && now-renewedAt>=30_000) {
            renewBusinessWork(workClaim,now);
            renewedAt=now;
          }
        }
        try { assertBusinessStackPins(stackAssignment); } catch {
          throw new InferenceStop("auth", "The approved Business Stack revision was revoked.");
        }
        if (commercial && !commercialJobAllowed(id, job.id)) throw new InferenceStop("limit", "Commercial authority is inactive or has changed.");
        if (Date.now() >= deadline) throw new InferenceStop("limit", "Job chain active time limit reached.");
        if (!reportJobPaymentActive(id, job.id)) throw new InferenceStop("limit", "The report payment is reversed or needs settlement review.");
        if (config.businessAssignment && !growthWorkerActive(id)) {
          throw new InferenceStop("limit", "The assigned funded work ended or its payment or allocation needs review.");
        }
        if (delegatedTask !== undefined) {
          const reason = delegatedPaymentBlock(id, delegatedTask);
          if (reason) throw new InferenceStop("limit", reason);
        }
        if (abort.signal.aborted || jobs.pauseReason() || ((unattended || supervised) && fleetPaused())) {
          throw new InferenceStop("limit", "Worker stopped or agent paused.");
        }
      };
      try {
        active();
        if (businessWork) {
          let started:ReturnType<typeof startBusinessWork>;
          try { started=startBusinessWork(id,job.id,Date.now()); }
          catch { throw new InferenceStop("limit","Business work needs reconciliation before another attempt."); }
          if (started.kind==="completed") {
            active();
            jobs.complete(job,started.output);
            return {state:"succeeded" as const,jobId:job.id};
          }
          workClaim=started.claim;
          renewedAt=Date.now();
        }
        const growthReview = id === "chief-of-staff" && !job.effectStarted
          ? queuedGrowthReviewOutput(job.id, job.prompt) : undefined;
        if (growthReview !== undefined) {
          active();
          jobs.complete(job, growthReview);
          return { state: "succeeded" as const, jobId: job.id };
        }
        const schedule = jobs.scheduleFor(job.id);
        const workspace = path.join(directory, "workspace");
        const fleet = fleetDirectory();
        let baseAssignment: ReturnType<typeof roleForAgent>;
        try {
          stackAssignment = caseJobRole(id,job.id) ?? businessStackAssignment(id);
          baseAssignment = stackAssignment ?? roleForAgent(fleet, id);
        } catch {
          throw new InferenceStop("auth", "The Business Stack assignment requires review.");
        }
        const learned = scopedCase ? undefined : activeSharedLearning(baseAssignment) ?? activeRoleLearning(db.raw, baseAssignment);
        const assignment = learned && baseAssignment
          ? { ...baseAssignment, skills: [...baseAssignment.skills, learned.item] } : baseAssignment;
        const report = schedule && assignment?.catalogReportSchedule === schedule
          ? catalogReport(openWorkspace(workspace)) : undefined;
        let skillSnapshot: ReturnType<typeof resolveJobSkillRole>;
        try {
          skillSnapshot = resolveJobSkillRole(db.raw, job.id, fleet, assignment, report?.fingerprint, job.prompt, learned ? { [learned.item.name]: learned.body } : undefined);
        } catch {
          throw new InferenceStop("auth", "The job's approved skills or catalog inputs could not be verified. Restore them or resolve the job before continuing.");
        }
        const jobBudget = { maxCalls: businessWork && partitionJobPolicy(id,job.id)==="partition" ? 1 : config.maxTurns, maxTokens: config.maxJobTokens, used: () => jobs.usage(job.id) };
        const fileWork = dispatch.kind === "chief-chat" || dispatch.kind === "worker-chat" ? fileWorkScope(db.raw, job.id) : undefined;
        if (fileWork && fileWork.agentId !== id) throw new InferenceStop("auth", "Conversation workspace does not belong to this agent.");
        delegatedTask = dispatch.kind === "worker-chat" ? delegatedWorkerTask(db.raw, job.id) : undefined;
        if (delegatedTask !== undefined) {
          const reason = delegatedExecutionBlock(id, db.raw, delegatedTask);
          if (reason) throw new InferenceStop("budget", reason);
        }
        let constitution = "";
        if (id === "chief-of-staff") {
          try { constitution = pinnedChiefConstitutionPrompt(job.id, job.prompt); }
          catch { throw new InferenceStop("auth", "The pinned Chief constitution is unavailable. Review the job before continuing."); }
        }
        const mode = executionMode(dispatch, fileWork);
        if (review && mode.kind !== "review") throw new InferenceStop("auth", "Review requires a capped draft.");
        const instructions = dispatch.kind === "chief-chat" ? minimiseEvidence(config.instructions) : config.instructions;
        const jobActivity = activity = new JobActivity(db.raw, job.id);
        const textStream = review ? undefined : jobActivity.textStream(supervised);
        const { inference, providerId } = admittedInference({ id, directory, config, policy, mode, unattended, openRouterProvider, active,
          request: { db: db.raw, ...config, jobId: job.id, signal: abort.signal, jobBudget,
            onText: textStream ? text => { active(); textStream(text); } : undefined,
            beforeReserve: review ? active : undefined } });
        if (mode.kind === "conversation") {
          const output = await runConversationTools({
            db: db.raw, jobId: job.id, scope: mode.scope, name: config.name,
            instructions: [
              instructions,
              constitution,
              id === "chief-of-staff" ? chiefPlaybookInstructions(providerId) : "",
              config.businessAssignment?.procedure,
            ].filter(Boolean).join("\n\n"),
            prompt: job.prompt, workspace,
            readOnlyFiles: assignment?.catalogReportSchedule ? [...catalogInputs, catalogReportFile] : [],
            inference, runner: { provider: providerId, model: inference.getDefaultModel() },
            authorizedProviders: config.providerChain,
            active, beforeEffect: () => { active(); jobs.markEffect(job); },
            clearDraft: () => { active(); jobActivity.clearDraft(); },
            activity: kind => { active(); jobActivity.record(kind); },
            checkpoint: (requestId, checkpoint) => {
              active();
              jobs.saveCheckpoint(job, requestId, checkpoint, "collected-helpers");
            },
          });
          active();
          jobs.complete(job, output);
          return { state: "succeeded", jobId: job.id };
        }
        const task = report && assignment ? `verified-report:${assignment.business}:${assignment.role}:${schedule}` : schedule;
        const skills = task ? new LearnedSkills(db.raw, false) : undefined;
        const skillTask = task && skills ? { task, skill: skills.pin(job.id, task) } : undefined;
        // Keep bounded queue inference. Managers draft privately without any tools.
        const execute = businessWork || venture || mode.kind === "text" || mode.kind === "review" ? runTextDraft : runLocalAutomaton;
        let invalidReport = false;
        await execute({
          ...config,
          instructions: review ? "Use only the supplied assessment. State uncertainty and provide a short recommendation." : scopedCase
            ? Object.values(skillSnapshot.contents).map(files=>files["SKILL.md"]??"").join("\n")
            : [
              instructions,constitution,
              id === "chief-of-staff" ? chiefPlaybookInstructions(policy.monetary?.provider ?? policy.preferred) : "",
              config.businessAssignment ? formatBusinessAssignment(config.businessAssignment, policy.monetary?.provider ?? policy.preferred) : "",
            ].filter(Boolean).join("\n\n"),
          db, inference, prompt: job.prompt, workspace, skillTask,
          chiefLearning: mode.kind === "queue" && id === "chief-of-staff" ? command => sharedLearningCommand(id, command) : undefined,
          managerLearning: mode.kind === "queue" && assignment?.role === "manager" ? {
            targets: () => roleLearningTargets(id),
            list: agent => roleLearningList(id, agent),
            review: (agent, version, decision) => roleLearningReview(id, agent, version, decision),
          } : undefined,
          role: mode.kind === "queue" && skillSnapshot.role ? {
            fleet, assignment: skillSnapshot.role, snapshot: skillSnapshot,
            onViewed: name => markJobSkillViewed(db.raw, job.id, name),
          } : undefined, catalogReport: !!report,
          scopedCase,
          purchaseContext: { agent: id, jobId: job.id },
          activity: kind => { if (hostCurrent()) jobActivity.recordBestEffort(kind); },
          active, beforeEffect: () => {
            active();
            if (businessWork) throw new InferenceStop("limit","Business work requires a separately authorised effect adapter.");
            if (commercial) active();
            jobs.markEffect(job);
          }, checkpoint: jobs.checkpoint(job.id),
          saveProgress: progress => {
            active();
            if (progress.kind === "done") {
              const artifact = progress.skillDraft?.artifact ?? skillTask?.skill?.artifact;
              const writtenFiles = progress.writtenFiles ?? [];
              const verified = report ? report.verifies(writtenFiles) : hasVerifiedArtifact(workspace, artifact, writtenFiles);
              if (report) recordSharedOutcome(skillSnapshot, job.id, verified);
              if (report && assignment) recordCatalogLearning(db.raw, job.id, assignment, report.fingerprint,
                progress.catalogPrepared ?? false, verified, progress.skillDraft?.procedure);
              if (report && !verified) { invalidReport = true; return; }
              if (task && !unsafeLearnedDraft(progress.skillDraft?.procedure)) skills?.finish(job.id, task, progress.skillDraft, verified, report?.fingerprint);
              if (workClaim) completeBusinessWork(workClaim,progress.output,Date.now());
              if (review) db.raw.transaction(() => {
                active();
                jobs.complete(job, progress.output);
              }).immediate();
              else jobs.complete(job, progress.output, task || supervised || commercial ? undefined : progress.continuation);
            } else {
              const { kind, requestId, ...checkpoint } = progress;
              jobs.saveCheckpoint(job, requestId, checkpoint);
            }
          },
        });
        if (jobs.get(job.id)?.state !== "succeeded") active();
        if (invalidReport) throw new InferenceStop("limit", "The supplier report did not match the approved catalog inputs.");
        return { state: "succeeded" as const, jobId: job.id };
      } catch (error) {
        if (hostAuthorityLost || !hostCurrent()) {
          return { state: "idle", jobId: job.id, error: "The coordinator cannot confirm this host epoch. The job is left for recovery." };
        }
        const kind = error instanceof InferenceStop ? error.kind : "internal";
        const description = error instanceof InferenceStop ? error.message : "Worker stopped on a local error.";
        const fleetStop = unattended && fleetPaused();
        const action = jobs.pauseReason() || kind === "auth" || kind === "budget" || kind === "usage"
          ? "pause" : Date.now() < deadline && (kind === "transport" || abort.signal.aborted) ? "retry" : "fail";
        const state = jobs.interrupt(job, { description, kind: error instanceof InferenceStop ? error.reason ?? error.kind : "internal" },
          supervised ? "fail" : fleetStop && action === "fail" ? "retry" : action, config.maxJobRetries);
        if (unattended && (state === "needs_review" || action === "pause")) {
          console.error(`Agent ${id} needs attention (${job.id}): ${description}`);
        }
        return { state, jobId: job.id, error: description };
      } finally {
        clearInterval(heartbeat);
        if (hostCurrent()) {
          activity?.finish(() => Boolean(jobs.get(job.id)?.output));
          db.setAgentState("sleeping");
        }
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
