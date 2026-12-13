import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, initializeAgent, setUnattended, stateFile } from "../local-config.js";
import { privateWrite } from "../private-storage.js";
import { confirmOperatingMandate, operatingMandate } from "../operating-mandate.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { jobAttempts } from "../state/provider-usage.js";
import { dispatchQueue } from "../supervisor.js";
import { work } from "../agent/worker.js";
import { workspaceActivity, workspaceJob } from "../jobs/workspace-reads.js";
import { pauseFleet } from "../state/fleet-state.js";
import { observePath } from "../state/connectivity.js";
import { growthReviewPrompt } from "../commerce/growth-service.js";

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "job-recovery-service-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL", "");
  privateWrite("chatgpt-session.json", JSON.stringify({
    clientId: "fixture", subject: "fixture", email: "fixture@example.net", accessToken: "fixture-plan",
    refreshToken: "fixture", idToken: "fixture", expiresAt: Date.now() + 3_600_000, checkedAt: Date.now(),
    refreshedAt: Date.now(), model: "gpt-6-luna", scopes: ["chatgpt.tokens.use.direct"],
  }));
  privateWrite("openai-connection.json", JSON.stringify({ key: "fixture", checkedAt: Date.now() }));
  confirmOperatingMandate({
    confirm: true, policyVersion: operatingMandate().policyVersion, expectedRevision: 0,
    terms: { research: true, supplierAudits: true, manageTeams: true, customerReplies: true,
      openAi: true, tavily: true, agentMail: true, inboundOnly: true,
      monthlyAudCents: 0, monthlyUsdCents: 500, reserveAudCents: 0, growthPercent: 0 },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

async function agent(id: string) {
  const directory = await createConfiguredAgent({ id, name: id, instructions: "Prepare a local draft.", provider: "openai" });
  setUnattended(directory, { monthlyLimitNanos: 1_000_000_000, maxRequestNanos: 1_000_000 });
  return directory;
}

function providerResponse(id: string) {
  return new Response(`data: ${JSON.stringify({ type: "response.completed", response: {
    id, model: "gpt-6-luna", usage: { input_tokens: 40, output_tokens: 5 },
    output: [{ type: "message", content: [{ type: "output_text", text: "Draft complete." }] }],
  } })}\n\n`);
}

function openAiFixture(response: (body: string) => Promise<Response> | Response) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
    const body = String(init.body);
    sent.push(body);
    return response(body);
  });
  return sent;
}

function jobsFor(id: string) {
  const db = createDatabase(stateFile(path.join(home, "agents", id)));
  return { db, jobs: new JobStore(db.raw) };
}

it("recovers a lost pre-effect claim through work, records the remedy, then completes it once", async () => {
  await agent("alpha");
  const fixtureRequests = openAiFixture(() => providerResponse("recovered-response"));
  const { db, jobs } = jobsFor("alpha");
  const id = "initial-review";
  const now = Date.now();
  try {
    expect(jobs.claim(now, now + 300_000, true, id)).toMatchObject({ id, state: "running", effectStarted: 0 });
    expect(await work("alpha", true)).toEqual({ state: "idle" });
    expect(jobs.get(id)).toMatchObject({ state: "queued", attempts: 1 });
    expect(workspaceJob("alpha", id)?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Previous claim recovered · retry scheduled" }),
    ]));
    expect(fixtureRequests).toEqual([]);

    vi.spyOn(Date, "now").mockReturnValue(now + 10_000);
    expect((await dispatchQueue(["alpha"], "supervisor")).ids).toEqual(["alpha"]);
    expect(await work("alpha", true)).toMatchObject({ state: "succeeded", jobId: id });
    expect(jobs.get(id)).toMatchObject({ state: "succeeded", attempts: 2 });
    expect(jobAttempts(db.raw, id).filter(attempt => attempt.status === "actual")).toHaveLength(1);
    expect(fixtureRequests).toHaveLength(1);
  } finally {
    db.close();
  }
});

it("waits out a provider rate limit and retries the same job without a second charge", async () => {
  await agent("alpha");
  let responses = 0;
  const fixtureRequests = openAiFixture(() => {
    responses++;
    return responses === 1
      ? new Response(null, { status: 429, headers: { "Retry-After": "30" } })
      : providerResponse("after-limit");
  });
  const { db, jobs } = jobsFor("alpha");
  try {
    const first = await work("alpha", true);
    expect(first).toMatchObject({ state: "queued", jobId: "initial-review" });
    expect(jobs.get("initial-review")).toMatchObject({ state: "queued", attempts: 1 });
    expect((await dispatchQueue(["alpha"], "supervisor")).ids).toEqual([]);
    expect(workspaceActivity().dispatcher.reason).toMatch(/rate limit/i);

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    expect((await dispatchQueue(["alpha"], "supervisor")).ids).toEqual(["alpha"]);
    expect(await work("alpha", true)).toMatchObject({ state: "succeeded", jobId: "initial-review" });
    expect(jobs.get("initial-review")).toMatchObject({ state: "succeeded", attempts: 2 });
    expect(jobAttempts(db.raw, "initial-review").map(attempt => attempt.status)).toEqual(["rejected", "actual"]);
    expect(fixtureRequests).toHaveLength(2);
  } finally {
    db.close();
  }
});

it("holds a timeout after send for review while unaffected work continues", async () => {
  await agent("alpha");
  await initializeAgent("chief-of-staff", "Use local evidence only.");
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/input_tokens")) return Response.json({ input_tokens: 40 });
    const body = String(init.body);
    sent.push(body);
    if (body.includes("Prepare a local draft.") && sent.length === 1) {
      throw new DOMException("Fixture timed out after accepting the request.", "TimeoutError");
    }
    throw new Error("Unexpected second provider request.");
  });
  const alpha = jobsFor("alpha");
  const chief = jobsFor("chief-of-staff");
  try {
    const timedOut = await work("alpha", true);
    expect(timedOut).toMatchObject({ state: "needs_review", jobId: "initial-review" });
    expect(alpha.jobs.get("initial-review")).toMatchObject({ state: "needs_review" });
    expect(jobAttempts(alpha.db.raw, "initial-review")).toMatchObject([{ status: "unresolved" }]);
    expect(workspaceActivity().reviews).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "initial-review", agentId: "alpha", state: "needs_review" }),
    ]));
    expect(workspaceJob("alpha", "initial-review")?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Review required" }),
    ]));

    expect(await work("alpha", true)).toMatchObject({ state: "idle" });
    expect((await dispatchQueue(["alpha"], "supervisor")).ids).not.toContain("alpha");
    expect(sent).toHaveLength(1);

    chief.jobs.enqueueOnce("sales-local", growthReviewPrompt);
    observePath(false);
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-local" });
    expect(sent).toHaveLength(1);
  } finally {
    alpha.db.close();
    chief.db.close();
  }
});

it("admits only one effect from competing scheduler ticks and leaves a paused job untouched", async () => {
  await agent("alpha");
  const fixtureRequests = openAiFixture(async () => {
    await new Promise(resolve => setImmediate(resolve));
    return providerResponse("single-scheduler-response");
  });
  const { db, jobs } = jobsFor("alpha");
  try {
    const [first, second] = await Promise.all([
      dispatchQueue(["alpha"], "supervisor"),
      dispatchQueue(["alpha"], "supervisor"),
    ]);
    expect(first.ids).toEqual(["alpha"]);
    expect(second.ids).toEqual(["alpha"]);
    const results = await Promise.all([work("alpha", true), work("alpha", true)]);
    expect(results.filter(result => result.state === "succeeded")).toHaveLength(1);
    expect(jobs.get("initial-review")).toMatchObject({ state: "succeeded", attempts: 1 });
    expect(fixtureRequests).toHaveLength(1);

    jobs.enqueue("Paused work must not resume.", Date.now());
    const pausedId = jobs.next()!.id;
    const pauseTransitionCount = db.raw.prepare(
      "SELECT COUNT(*) FROM job_transitions WHERE job_id=? AND kind='claim'",
    ).pluck().get(pausedId);
    pauseFleet(true);
    expect(await work("alpha", true)).toEqual({ state: "idle" });
    expect((await dispatchQueue(["alpha"], "supervisor")).ids).toEqual([]);
    expect(jobs.get(pausedId)).toMatchObject({ state: "queued", attempts: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) FROM job_transitions WHERE job_id=? AND kind='claim'")
      .pluck().get(pausedId)).toBe(pauseTransitionCount);
    expect(fixtureRequests).toHaveLength(1);
    expect(workspaceActivity().dispatcher.fleetPaused).toBe(true);
  } finally {
    db.close();
  }
});

it("stops after the configured recovery budget and keeps offline Chief work moving", async () => {
  await agent("alpha");
  await initializeAgent("chief-of-staff", "Use local evidence only.");
  const fixtureRequests = openAiFixture(() => providerResponse("unaffected-agent"));
  const { db, jobs } = jobsFor("alpha");
  const chief = jobsFor("chief-of-staff");
  let now = Date.now();
  try {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    for (let attempt = 0; attempt < 3; attempt++) {
      clock.mockReturnValue(now);
      expect(jobs.claim(now, now + 300_000, true, "initial-review")).toMatchObject({
        id: "initial-review", state: "running",
      });
      expect(await work("alpha", true)).toEqual({ state: "idle" });
      now += 10_000;
    }

    expect(jobs.get("initial-review")).toMatchObject({ state: "failed", attempts: 3 });
    expect(db.raw.prepare("SELECT retry_count FROM agent_jobs WHERE id='initial-review'").pluck().get()).toBe(2);
    expect(workspaceJob("alpha", "initial-review")?.events.filter(event => event.label.startsWith("Previous claim recovered")))
      .toHaveLength(3);
    expect(fixtureRequests).toEqual([]);

    chief.jobs.enqueueOnce("sales-local", growthReviewPrompt);
    observePath(false);
    expect(await work("chief-of-staff")).toMatchObject({ state: "succeeded", jobId: "sales-local" });
    expect(fixtureRequests).toEqual([]);
  } finally {
    db.close();
    chief.db.close();
  }
});
