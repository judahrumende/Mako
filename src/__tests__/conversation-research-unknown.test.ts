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
  fs.rmSync(home, { recursive: true, force: true });
});

it("holds the original Brave search reservation after transport ambiguity and blocks exact replay", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-1", jobId: "job-1" };
  const query = "Australia wholesale office supplies";
  const dispatched: string[] = [];
  let beforeRequest = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    throw new Error("fixture: transport closed after dispatch");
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

it("allows an exact retry after a confirmed failed HTTP request", async () => {
  const scope = { agentId: "alpha", conversationId: "conversation-3", jobId: "job-3" };
  const query = "Australia wholesale office supplies";
  const dispatched: string[] = [];
  let calls = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    dispatched.push(url.searchParams.get("q") ?? "");
    if (calls++ === 0) return new Response("rate limited", { status: 429 });
    return Response.json({ web: { results: [] } });
  });

  const first = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(first).toMatchObject({ status: "failed", detail: expect.stringContaining("rate or usage limit") });
  expect(first.detail).not.toContain("unknown");
  const retry = JSON.parse(await searchBraveForResearch(scope, query, () => {}));
  expect(retry).toMatchObject({ status: "succeeded", searchId: expect.any(Number) });
  expect(retry.searchId).not.toBe(first.searchId);
  expect(dispatched).toEqual([query, query]);
  expect(researchAllowance()).toMatchObject({ reservedToday: 2, available: 1 });
  expect(researchEvidence("alpha", ["job-3"])).toMatchObject([
    { id: retry.searchId, status: "succeeded", outcome: "confirmed" },
    { id: first.searchId, status: "failed", outcome: "rejected" },
  ]);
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
