import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createConfiguredAgent, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { homeSummaryProvenanceRoute } from "../dashboard/home-summary-provenance-route.js";

let home: string;
let server: Server;
let origin: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "home-summary-provenance-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void homeSummaryProvenanceRoute({ request, response, pathname: url.pathname, searchParams: url.searchParams } as never).then(result => {
      if (result === false && !response.writableEnded) { response.writeHead(404); response.end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test server address");
  origin = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  server.closeAllConnections();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("reports missing consequential-change and Chief summary sources as unavailable", async () => {
  const response = await fetch(`${origin}/api/home/provenance`);
  const body = await response.json() as Record<string, any>;
  expect(response.status).toBe(200);
  expect(body.consequentialChanges).toMatchObject({ availability: "unavailable", summary: null });
  expect(body.chiefSummary).toMatchObject({ availability: "unavailable", summary: null, recordedCounts: null });
  expect(body.consequentialChanges.coverageReason).toMatch(/owner-scoped.*complete/i);
});

it("summarizes only recorded Chief job states and reports their incomplete provenance without exposing job text", async () => {
  const directory = await createConfiguredAgent({ id: "chief-of-staff", name: "Chief", instructions: "Fixture", openRouterKey: "fixture" });
  const db = createDatabase(stateFile(directory));
  try {
    const jobs = new JobStore(db.raw);
    const done = jobs.enqueue("PRIVATE prompt text", Date.now() - 1000);
    const claim = jobs.claim(Date.now() - 1000, Date.now() + 100_000)!;
    jobs.complete(claim, "PRIVATE output text");
    jobs.enqueue("PRIVATE queued prompt", Date.now());
    expect(jobs.get(done)?.state).toBe("succeeded");
  } finally { db.close(); }
  const before = readFileSync(stateFile(directory));
  const response = await fetch(`${origin}/api/home/provenance`);
  const body = await response.json() as Record<string, any>;
  expect(response.status).toBe(200);
  expect(body.chiefSummary).toMatchObject({ availability: "partial", source: "agent_jobs", coverage: "current-records-only",
    recordedCounts: { total: 2, queued: 1, running: 0, needsReview: 0, succeeded: 1, failed: 0 } });
  expect(body.chiefSummary.evidenceSources).toMatchObject({ agentJobs: "present", jobTransitions: "present", chiefActivity: "present", historicalGaps: "present" });
  expect(body.chiefSummary.summary).toMatch(/Recorded Chief job rows/);
  expect(body.chiefSummary.coverageReason).toMatch(/completeness marker/i);
  expect(body.chiefSummary.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(body)).not.toMatch(/PRIVATE prompt|PRIVATE output/i);
  expect(readFileSync(stateFile(directory))).toEqual(before);
  expect(body.consequentialChanges).toMatchObject({ availability: "unavailable", summary: null });
});

it("rejects non-GET requests and ignores unrelated routes", async () => {
  expect((await fetch(`${origin}/api/home/provenance`, { method: "POST" })).status).toBe(403);
  expect((await fetch(`${origin}/not-home-provenance`)).status).toBe(404);
});
