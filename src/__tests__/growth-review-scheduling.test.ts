import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { withFinance } from "../manual-finance.js";
import { growthService, growthReviewPrompt, recordGrowthReview } from "../commerce/growth-service.js";
import { workspaceJobs, workspaceJob } from "../jobs/workspace-reads.js";
import { work } from "../agent/worker.js";
import { pauseFleet } from "../state/fleet-state.js";

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

async function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-growth-scheduling-"));
  homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Review growth.", openRouterKey: "fixture" });
  withFinance(f => f.saveBudget({ seedCents: 2000, reserveCents: 1000, reinvestPercent: 25, minimumReturnPercent: 200 }));
  function jobs(action: (store: JobStore) => void) {
    const db = createDatabase(stateFile(directory));
    try { action(new JobStore(db.raw, false)); } finally { db.close(); }
  }
  const reconcile = () => growthService({ action: "reconcile", approved: true, evidence: "Fixture costs",
    cashExpensesCents: 0, laborCents: 0, holdsCents: 0, otherCommitmentsCents: 0 });
  return { jobs, reconcile };
}

it("keeps a paused growth review visible and resumes the same review without inference", async () => {
  const f = await fixture();
  f.jobs(jobs => jobs.pause("Awaiting owner"));
  f.reconcile();
  recordGrowthReview();
  const pending = workspaceJobs("active", null).jobs.filter(job => job.title === growthReviewPrompt.slice(0, 96));
  expect(pending).toHaveLength(1);
  const id = pending[0]!.id;
  expect(workspaceJob("chief-of-staff", id)).toMatchObject({ state: "queued" });
  expect(await work("chief-of-staff")).toMatchObject({ state: "idle" });
  f.jobs(jobs => jobs.resume());
  recordGrowthReview();
  expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: id });
  expect(workspaceJob("chief-of-staff", id)).toMatchObject({ state: "succeeded", output: expect.stringContaining("No model inference was needed") });
  expect(workspaceJobs("all", null).jobs.filter(job => job.title === growthReviewPrompt.slice(0, 96))).toHaveLength(1);
});

it("keeps a fleet-paused review queued until the fleet resumes", async () => {
  const f = await fixture();
  pauseFleet(true);
  f.reconcile();
  const scheduled = recordGrowthReview();
  expect(scheduled.status).toBe("existing");
  const pending = workspaceJobs("active", null).jobs.filter(job => job.title === growthReviewPrompt.slice(0, 96));
  expect(pending).toHaveLength(1);
  expect(await work("chief-of-staff")).toMatchObject({ state: "idle" });
  pauseFleet(false);
  expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: pending[0]!.id });
});
