import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { privateWrite } from "../inference/chatgpt-session.js";
import { braveSearchStatus, searchBraveForResearch } from "../integrations/brave-search.js";
import { researchAllowance, researchEvidence, reserveResearch, saveResearchAllowance } from "../state/conversation-research.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-brave-research-unknown-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  saveResearchAllowance(true, 3);
  privateWrite("sales-search.json", JSON.stringify({
    key: "fixture-brave-key", market: "Australia", enabled: true,
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fs.rmSync(home, { recursive: true, force: true });
});

it("holds an ambiguous exact replay without starving independent search work", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-1", jobId: "job-1" };
  const query = "Australia wholesale office supplies";
  const dispatched: string[] = [];
  let beforeRequest = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const requested = url.searchParams.get("q") ?? "";
    dispatched.push(requested);
    if (requested === query) throw new Error("fixture: transport closed after dispatch");
    return Response.json({ web: { results: [] } });
  });

  const first = JSON.parse(await searchBraveForResearch(scope, query, () => { beforeRequest++; }));
  expect(first).toMatchObject({ status: "failed", searchId: expect.any(Number), detail: expect.stringContaining("unknown") });
  expect(researchEvidence("alpha", ["job-1"])).toMatchObject([{
    id: first.searchId, agentId: "alpha", conversationId: "conversation-1", jobId: "job-1",
    query, status: "failed", outcome: "unknown", detail: expect.stringContaining("unknown"),
  }]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 2 });

  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => { beforeRequest++; }));
  expect(retry).toMatchObject({ status: "blocked", detail: expect.stringContaining("previous search") });
  expect(retry.searchId).not.toBe(first.searchId);
  expect(dispatched).toEqual([query]);
  expect(beforeRequest).toBe(1);
  expect(researchEvidence("alpha", ["job-1"])).toMatchObject([
    { id: retry.searchId, status: "blocked", query },
    { id: first.searchId, status: "failed", outcome: "unknown", query },
  ]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 2 });
  expect(braveSearchStatus().configured).toBe(true);

  for (let i = 0; i < 5; i++) {
    expect(JSON.parse(await searchBraveForResearch(scope, query, () => { beforeRequest++; })))
      .toMatchObject({ status: "blocked" });
  }
  const independent = JSON.parse(await searchBraveForResearch(scope, "Australia wholesale stationery", () => { beforeRequest++; }));
  expect(independent).toMatchObject({ status: "succeeded" });
  expect(dispatched).toEqual([query, "Australia wholesale stationery"]);
  expect(beforeRequest).toBe(2);
  expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 1 });
});

it("does not replay an exact search that remained reserved across a process interruption", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-2", jobId: "job-2" };
  const query = "Australia wholesale office supplies";
  const original = reserveResearch(scope, query);
  const dispatched: string[] = [];
  let beforeRequest = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    throw new Error("fixture: unexpected replay");
  });

  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => { beforeRequest++; }));
  expect(retry).toMatchObject({ status: "blocked", detail: expect.stringContaining("previous search") });
  expect(retry.searchId).not.toBe(original.id);
  expect(dispatched).toEqual([]);
  expect(beforeRequest).toBe(0);
  expect(researchEvidence("alpha", ["job-2"])).toMatchObject([
    { id: retry.searchId, status: "blocked", query },
    { id: original.id, status: "reserved", outcome: "pending", query },
  ]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 2 });
});

it("waits for the documented 429 rate-limit window before an exact retry", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-3", jobId: "job-3" };
  const query = "Australia wholesale office supplies";
  const dispatched: string[] = [];
  let calls = 0;
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    if (calls++ === 0) return Response.json({ type: "ErrorResponse", error: { code: "RATE_LIMITED", status: 429 } }, {
      status: 429, headers: { "X-RateLimit-Reset": "2,86400" },
    });
    return Response.json({ web: { results: [] } });
  });

  const first = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(first).toMatchObject({ status: "failed", detail: expect.stringContaining("rate or usage limit") });
  expect(first.detail).not.toContain("unknown");
  expect(researchEvidence("alpha", ["job-3"])).toMatchObject([{ outcome: "rejected", retryAfterAt: now + 2000 }]);
  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(retry).toMatchObject({ status: "blocked", detail: expect.stringContaining("retry window") });
  expect(dispatched).toEqual([query]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 2 });
  vi.setSystemTime(now + 2000);
  const recovered = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(recovered).toMatchObject({ status: "succeeded", searchId: expect.any(Number) });
  expect(recovered.searchId).not.toBe(first.searchId);
  expect(dispatched).toEqual([query, query]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 1 });
  expect(researchEvidence("alpha", ["job-3"])).toMatchObject([
    { id: recovered.searchId, status: "succeeded", outcome: "confirmed" },
    { status: "blocked", outcome: "not-dispatched" },
    { id: first.searchId, status: "failed", outcome: "rejected" },
  ]);
});

it("uses the monthly reset for a documented QUOTA_LIMITED response", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-6", jobId: "job-6" };
  const query = "Australia wholesale stationery";
  const dispatched: string[] = [];
  let calls = 0;
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    if (calls++ === 0) return Response.json({ type: "ErrorResponse", error: { code: "QUOTA_LIMITED", status: 429 } }, {
      status: 429, headers: { "X-RateLimit-Reset": "1,5" },
    });
    return Response.json({ web: { results: [] } });
  });

  const first = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(first).toMatchObject({ status: "failed" });
  expect(researchEvidence("alpha", ["job-6"])).toMatchObject([{ outcome: "rejected", retryAfterAt: now + 5000 }]);
  for (const offset of [0, 4999]) {
    vi.setSystemTime(now + offset);
    expect(JSON.parse(await searchBraveForResearch(scope, query, () => {}))).toMatchObject({ status: "blocked" });
  }
  expect(dispatched).toEqual([query]);
  vi.setSystemTime(now + 5000);
  expect(JSON.parse(await searchBraveForResearch(scope, query, () => {}))).toMatchObject({ status: "succeeded" });
  expect(dispatched).toEqual([query, query]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 1 });
});

it("holds a server error response as unknown because Brave does not guarantee endpoint-specific 5xx billing semantics", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-4", jobId: "job-4" };
  const query = "Australia wholesale office supplies";
  const dispatched: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    return new Response("server error", { status: 503 });
  });

  const first = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(first).toMatchObject({ status: "failed", detail: expect.stringContaining("unknown") });
  expect(retry).toMatchObject({ status: "blocked" });
  expect(dispatched).toEqual([query]);
  expect(researchEvidence("alpha", ["job-4"])).toMatchObject([
    { id: retry.searchId, status: "blocked", outcome: "not-dispatched" },
    { id: first.searchId, status: "failed", outcome: "unknown" },
  ]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1, available: 2 });
});

it("records a stopped pre-dispatch reservation separately and allows the exact search later", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-5", jobId: "job-5" };
  const query = "Australia wholesale office supplies";
  let dispatched = 0;
  vi.stubGlobal("fetch", async () => {
    dispatched++;
    return Response.json({ web: { results: [] } });
  });

  await expect(searchBraveForResearch(scope, query, () => { throw new Error("fixture: stopped before fetch"); }))
    .rejects.toThrow("stopped before fetch");
  expect(researchEvidence("alpha", ["job-5"])).toMatchObject([
    { status: "failed", outcome: "not-dispatched" },
  ]);
  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(retry).toMatchObject({ status: "succeeded" });
  expect(dispatched).toBe(1);
  expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 1 });
});
