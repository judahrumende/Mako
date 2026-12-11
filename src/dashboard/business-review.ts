import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { agentDirectory, fleetDirectory, loadAgent, stateFile } from "../local-config.js";
import { JobStore } from "../state/jobs.js";
import { BUSINESS_PLAYBOOKS } from "../business-playbook-catalog.js";
import { growthSnapshot, growthWorkerAuthority, reserveGrowthWorker } from "./growth-service.js";
import { approvedModelSpending } from "../inference/approved-model-spending.js";
import {
  extractWorkflowLessons, PLAYBOOK_REVISION, rankBusinessPlans, readWorkerProposal, renderBusinessPlaybook,
  parseProposalApproval, type BusinessAssignment, type WorkflowLesson,
} from "../business-playbook.js";

interface SuggestedLesson extends WorkflowLesson {
  id: string;
  source: string;
  method: number;
  plan: number;
  previouslyApproved: boolean;
}

export interface ProposalApproval {
  jobId: string;
  fingerprint: string;
  lessonIds: string[];
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function suggestedLessons(method: number): SuggestedLesson[] {
  const agents = path.join(fleetDirectory(), "agents");
  const sources: SuggestedLesson[] = [];
  for (const entry of fs.readdirSync(agents, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z][a-z0-9-]{0,31}$/.test(entry.name) || entry.name === "chief-of-staff") continue;
    try {
      const directory = agentDirectory(entry.name);
      const assignment = loadAgent(directory).businessAssignment;
      if (assignment?.method !== method) continue;
      const label = { source: "Earlier worker", method: assignment.method, plan: assignment.plan };
      for (const lesson of assignment.lessons) {
        sources.push({ ...lesson, ...label, id: digest(lesson), previouslyApproved: true });
      }
      const db = new Database(stateFile(directory), { readonly: true, fileMustExist: true });
      try {
        const jobs = db.prepare(`SELECT output FROM agent_jobs WHERE state = 'succeeded'
          AND instr(output, 'workflow-lessons') > 0 ORDER BY due_at DESC, id DESC LIMIT 12`).all();
        for (const row of jobs) {
          if (!row || typeof row !== "object" || !("output" in row) || typeof row.output !== "string") continue;
          for (const lesson of extractWorkflowLessons(row.output)) {
            sources.push({ ...lesson, ...label, id: digest(lesson), previouslyApproved: false });
          }
        }
      } finally {
        db.close();
      }
    } catch {
      continue;
    }
  }
  sources.sort((left, right) => Number(right.previouslyApproved) - Number(left.previouslyApproved) ||
    left.source.localeCompare(right.source));
  const unique = new Map<string, SuggestedLesson>();
  for (const source of sources) if (!unique.has(source.id)) unique.set(source.id, source);
  const lessons = [...unique.values()];
  const approved = lessons.filter(lesson => lesson.previouslyApproved);
  const drafts = lessons.filter(lesson => !lesson.previouslyApproved);
  return [...approved.slice(0, drafts.length ? 4 : 8), ...drafts.slice(0, 8 - Math.min(approved.length, 4))];
}

export function reviewWorkerProposal(jobId: string) {
  if (!/^[a-z0-9-]{1,128}$/i.test(jobId)) return undefined;
  const directory = agentDirectory("chief-of-staff");
  const file = stateFile(directory);
  if (!fs.existsSync(file)) return undefined;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const job = new JobStore(db, false).get(jobId);
    if (job?.state !== "succeeded" || !job.output) return undefined;
    const source = readWorkerProposal(job.output);
    if (!source) return undefined;
    if (source.kind === "legacy") return growthSnapshot().configured ? undefined : source;
    const usage = db.prepare(`SELECT SUM(cost_nanos) AS cost FROM provider_usage
      WHERE job_id = ? AND status <> 'rejected'
      HAVING COUNT(*) > 0 AND COUNT(*) = COUNT(CASE WHEN status = 'actual' THEN cost_nanos END)`).get(jobId);
    const chiefChargeUsdCents = usage && typeof usage === "object" && "cost" in usage && typeof usage.cost === "number"
      ? Math.ceil(usage.cost / 10_000_000) : null;
    const { proposal } = source;
    const growth = growthSnapshot();
    const policy = approvedModelSpending(loadAgent(directory));
    const decision = rankBusinessPlans(proposal, chiefChargeUsdCents, Date.now(), policy.monetary?.provider ?? policy.preferred,
      growth.configured ? growthWorkerAuthority(growth) : undefined);
    const methods = [...new Set(decision.evaluated.filter(candidate => candidate.blockers.length === 0)
      .map(candidate => candidate.method))].slice(0, 3);
    const lessons = methods.flatMap(method => suggestedLessons(method));
    const fingerprint = digest({ jobId, proposal, chiefChargeUsdCents, decision, revision: PLAYBOOK_REVISION, lessons,
      growth: growth.configured ? { stage: growth.stage, availableCents: growth.availableCents,
        orders: growth.orders, workers: growth.workers, review: growth.review } : null });
    return { kind: "business" as const, name: proposal.name, instructions: proposal.instructions, chiefChargeUsdCents,
      availableBudget: proposal.availableBudget, maxLoss: proposal.maxLoss, decision, lessons, fingerprint };
  } finally {
    db.close();
  }
}

export function businessAssignmentFor(approval: ProposalApproval, agentId: string): BusinessAssignment {
  const parsedApproval = parseProposalApproval(approval);
  const review = reviewWorkerProposal(parsedApproval.jobId);
  if (review?.kind !== "business" || review.fingerprint !== approval.fingerprint || !review.decision.selected) {
    throw new Error("Review the business proposal again before creating the worker.");
  }
  const selected = review.decision.evaluated.find(candidate =>
    candidate.method === parsedApproval.method && candidate.plan === parsedApproval.plan && candidate.blockers.length === 0);
  if (!selected) throw new Error("That plan is no longer eligible.");
  const lessons = parsedApproval.lessonIds.map(id => {
    const suggested = review.lessons.find(lesson => lesson.id === id);
    if (!suggested) throw new Error("Review the workflow lessons again before creating the worker.");
    const { challenge, improvement, verification } = suggested;
    return { challenge, improvement, verification };
  });
  reserveGrowthWorker({ jobId: parsedApproval.jobId, agentId, method: selected.method,
    reference: selected.evidenceRef, maxSpend: selected.maxSpend });
  return {
    method: selected.method, plan: selected.plan, revision: PLAYBOOK_REVISION,
    workerCapUsdCents: selected.workerCap, procedure: renderBusinessPlaybook(selected.definition), lessons,
  };
}

export function proposalReview(jobId: string) {
  const review = reviewWorkerProposal(jobId);
  if (!review || review.kind !== "business") return review;
  const recommended = review.decision.selected;
  return {
    kind: "business" as const, name: review.name, instructions: review.instructions,
    fingerprint: review.fingerprint, chiefChargeUsdCents: review.chiefChargeUsdCents,
    availableBudget: review.availableBudget, maxLoss: review.maxLoss, recommended: recommended
      ? { method: recommended.method, plan: recommended.plan } : null,
    plans: review.decision.evaluated.map(candidate => ({
      method: candidate.method, methodName: candidate.definition.name, plan: candidate.plan, title: candidate.definition.title,
      stage: candidate.definition.stage, expectedNet: candidate.expectedNet, downsideNet: candidate.downsideNet,
      maxSpend: candidate.maxSpend, workerCap: candidate.workerCap, daysToCash: candidate.daysToCash,
      blockers: candidate.blockers, evidence: candidate.evidence, evidenceRef: candidate.evidenceRef,
      assessedOn: candidate.assessedOn, expectedReceipts: candidate.expectedReceipts,
      downsideReceipts: candidate.downsideReceipts, costs: candidate.costs, sources: candidate.definition.sources,
    })),
      lessons: review.lessons.map(({ id, source, method, plan, previouslyApproved, challenge, improvement, verification }) => ({
      id, source, method, plan, previouslyApproved, challenge, improvement, verification,
    })),
  };
}

export const businessPlaybookCatalog = () => ({ revision: PLAYBOOK_REVISION, plans: BUSINESS_PLAYBOOKS });
