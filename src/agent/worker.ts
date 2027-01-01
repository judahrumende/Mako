import { checkReview, reviewPrefix, type ReviewAuthority } from "../conversations/command-execution.js";
import { minimiseEvidence } from "../conversations/command-evidence.js";
import { managedAgent } from "../commerce/managed-agent.js";
import { commercialJobAllowed, dispatchTeams } from "../commerce/team-dispatch.js";
import {partitionJobPolicy,partitionJobAllowed} from "../commerce/business-partitions.js";
import { businessWorkAllowed, startBusinessWork, renewBusinessWork, completeBusinessWork, recordBusinessWorkArtifact, type WorkClaim } from "../commerce/work-claims.js";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { withExecutionSlot, withProviderAccount, withWorkerLock, type WorkerLease } from "../dispatch-lock.js";
import { createDatabase } from "../state/database.js";
import { JobStore, type JobState } from "../state/jobs.js";
import { InferenceStop, type ProviderChatOptions, type ProviderClient } from "../inference/client.js";
import type { ChatMessage } from "../types.js";
import { approvedModelSpending, type ApprovedModelSpending } from "../inference/approved-model-spending.js";
import { openAiStatus } from "../inference/openai-session.js";
import { type ChiefModelSelection } from "../inference/chief-models.js";
import { providerOptions } from "./provider.js";
import { runLocalAutomaton, runTextDraft } from "./local-loop.js";
import { runBusinessWorkWithHelpers } from "./business-work-execution.js";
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
import { capabilityExecutionMatches, recordVerifiedCapabilityOutcome } from "../commerce/agent-capabilities.js";
import { verifiedBusinessWorkCapabilityOutcome } from "../commerce/work-claims.js";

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
  const result = await withWorkerLock(directory, async lease => {
    const config = loadAgent(directory);
    const policy = approvedModelSpending(config);
    if (unattended && (fleetPaused() || !policy.monetary?.automatic)) return { state: "idle" as const };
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
      if (unattended && policy.monetary?.provider === "openai" && !openAiStatus().connected) return { state: "idle" as const };
      const queued = dispatch.kind === "queue" ? jobs.next(false) : undefined;
      if (queued?.id.startsWith("commercial-team-")) dispatchTeams(Date.now());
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
      let { job } = claim;
      const venture = job.id.startsWith("commercial-venture-");
      const businessWork = job.id.startsWith("commercial-work-");
      const scopedCase=hasCaseJob(job.id);
      let workClaim:WorkClaim|undefined;
      let renewedAt=0;
      const commercial = venture || /^commercial-(team|chief)-/.test(job.id);
      let activity: JobActivity | undefined;
      const recordCapabilityOutcome = () => {
        if (!businessWork) return;
        try {
          const evidence=verifiedBusinessWorkCapabilityOutcome(id,job.id);
          if(evidence)recordVerifiedCapabilityOutcome(db.raw,evidence);
        } catch { console.error(`Capability outcome evidence could not be reconciled for Job ${job.id}.`); }
      };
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
      let stackAssignment: ReturnType<typeof businessStackAssignment>;
      const review = job.id.startsWith(reviewPrefix);
      const active = () => {
        if (review) checkReview(db.raw, job.id, dispatch.kind === "chief-chat" ? dispatch.reviewAuthority : undefined);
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
        if(commercial&&job.id.startsWith("commercial-team-")){
          dispatchTeams(Date.now());
          const current=jobs.get(job.id);
          if(current?.claim===job.claim)job=current;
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
            jobs.complete(job,started.output);
            recordCapabilityOutcome();
            return {state:"succeeded" as const,jobId:job.id};
          }
          workClaim=started.claim;
          renewedAt=Date.now();
        }
        const growthReview = id === "chief-of-staff" && !job.effectStarted
          ? queuedGrowthReviewOutput(job.id, job.prompt) : undefined;
        if (growthReview !== undefined) {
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
        let providerInputPrompt:string|undefined;
        const { inference, providerId } = admittedInference({ id, directory, config, policy, mode, unattended, openRouterProvider, active,
          request: { db: db.raw, ...config, jobId: job.id, signal: abort.signal, jobBudget, onText: review ? undefined : jobActivity.textStream(supervised),
            beforeReserve: review ? active : undefined,
            beforeDispatch: commercial&&job.id.startsWith("commercial-team-") ? () => {
              active();
              if(providerInputPrompt!==undefined&&job.prompt!==providerInputPrompt)
                throw new InferenceStop("limit","Manager notice changed before provider dispatch.");
            } : active } });
        const promptAtRunner=job.prompt;
        const promptAwareInference:ProviderClient=commercial&&job.id.startsWith("commercial-team-")?{
          ...inference,
          chat:async(messages:ChatMessage[],options?:ProviderChatOptions)=>{
            active();
            const current=jobs.get(job.id);
            if(current?.claim!==job.claim)throw new InferenceStop("limit","Manager notice Job claim changed before provider dispatch.");
            providerInputPrompt=current.prompt;
            if(current.prompt===promptAtRunner)return inference.chat(messages,options);
            const marker=`[creator] ${promptAtRunner}`;
            const index=messages.findIndex(message=>message.role==="user"&&message.content===marker);
            if(index<0)throw new InferenceStop("auth","Manager notice prompt changed without a refreshable creator message.");
            const refreshed=[...messages];
            refreshed[index]={...refreshed[index]!,content:`[creator] ${current.prompt}`};
            return inference.chat(refreshed,options);
          },
        }:inference;
        if (job.capabilityScopeJson && !capabilityExecutionMatches(job.capabilityScopeJson, providerId, inference.getDefaultModel())) {
          throw new InferenceStop("auth", "The pinned capability provider or model changed; reassessment is required.");
        }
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
            active, beforeEffect: () => jobs.markEffect(job),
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
        if(businessWork&&workClaim?.contract?.helperTasks?.length){
          const priorCheckpoint=jobs.checkpoint(job.id);
          const completed=await runBusinessWorkWithHelpers({db:db.raw,claim:workClaim,prompt:job.prompt,workspace,inference,
            active,beforeEffect:()=>{active();jobs.markEffect(job);},activity:jobActivity.record,
            checkpoint:(requestId,data,helperIds)=>jobs.saveCheckpoint(job,requestId,{...data,businessHelperRequestId:requestId,
              collectedBusinessHelperIds:helperIds??[]},
              helperIds?.length?{kind:"collected-business-helpers",helperIds}:"response"),
            messages:priorCheckpoint?.messages,checkpointRequestId:priorCheckpoint?.businessHelperRequestId,
            collectedHelperIds:priorCheckpoint?.collectedBusinessHelperIds});
          active();
          if(workClaim.contract.final&&workClaim.contract.artifactPath){
            jobs.markEffect(job);
            recordBusinessWorkArtifact(workClaim,workClaim.contract.artifactPath,completed.output,Date.now());
          }
          jobs.complete(job,completed.output);
          completeBusinessWork(workClaim,completed.output,Date.now());
          recordCapabilityOutcome();
          return {state:"succeeded" as const,jobId:job.id};
        }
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
          db, inference:promptAwareInference, prompt: job.prompt, workspace, skillTask,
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
          activity: jobActivity.recordBestEffort,
          active, beforeEffect: () => {
            if (businessWork) throw new InferenceStop("limit","Business work requires a separately authorised effect adapter.");
            if (commercial) active();
            jobs.markEffect(job);
          }, checkpoint: jobs.checkpoint(job.id),
          saveProgress: progress => {
            if (progress.kind === "done") {
              const artifact = progress.skillDraft?.artifact ?? skillTask?.skill?.artifact;
              const writtenFiles = progress.writtenFiles ?? [];
              const verified = report ? report.verifies(writtenFiles) : hasVerifiedArtifact(workspace, artifact, writtenFiles);
              if (report) recordSharedOutcome(skillSnapshot, job.id, verified);
              if (report && assignment) recordCatalogLearning(db.raw, job.id, assignment, report.fingerprint,
                progress.catalogPrepared ?? false, verified, progress.skillDraft?.procedure);
              if (report && !verified) { invalidReport = true; return; }
              if (task && !unsafeLearnedDraft(progress.skillDraft?.procedure)) skills?.finish(job.id, task, progress.skillDraft, verified, report?.fingerprint);
              if(workClaim?.contract?.final&&workClaim.contract.artifactPath) {
                jobs.markEffect(job);
                recordBusinessWorkArtifact(workClaim,workClaim.contract.artifactPath,progress.output,Date.now());
              }
              if (review) db.raw.transaction(() => {
                active();
                jobs.complete(job, progress.output);
              }).immediate();
              else jobs.complete(job, progress.output, task || supervised || commercial ? undefined : progress.continuation);
              if (workClaim) completeBusinessWork(workClaim,progress.output,Date.now());
            } else {
              const { kind, requestId, ...checkpoint } = progress;
              jobs.saveCheckpoint(job, requestId, checkpoint);
            }
          },
        });
        if (invalidReport) throw new InferenceStop("limit", "The supplier report did not match the approved catalog inputs.");
        recordCapabilityOutcome();
        return { state: "succeeded" as const, jobId: job.id };
      } catch (error) {
        if(error instanceof InferenceStop&&error.message==="Manager notice changed before provider dispatch."&&job.claim&&jobs.requeueClaimedPrompt(job.id,job.claim))
          return {state:"queued" as const,jobId:job.id};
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
