import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  citeSource, finishResearch, finishSourceRead, identifySource,
  researchAllowance, researchAndSourceEvidence, researchEvidence, unknownResearchOutcome,
  reserveResearch, reserveSourceRead, saveResearchAllowance, sourceEvidence,
} from "../state/conversation-research.js";

let home: string;
let filename: string;
const scope = { agentId: "agent", conversationId: "chat", jobId: "job" };
const first = { title: "First catalogue", url: "https://example.com/catalogue", snippet: "First discovery" };
const second = { title: "Price list", url: "https://example.com/prices", snippet: "Second source" };

beforeEach(() => {
  home = mkdtempSync(path.join(process.cwd(), ".scratch", "research-persistence-"));
  filename = path.join(home, "research.db");
  vi.stubEnv("ARCHIPELAGO_HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function discover(target = scope, sources = [first, second]) {
  const reservation = reserveResearch(target, "Fixture research", undefined, "search-helper");
  expect(reservation.status).toBe("reserved");
  finishResearch(reservation.id, { status: "succeeded", sources });
  return reservation.id;
}

it("keeps uninitialized or old stores readable without creating or migrating them on reads", () => {
  expect(researchAllowance()).toMatchObject({ enabled: false, available: 0 });
  expect(researchAndSourceEvidence(scope.agentId, [scope.jobId])).toEqual({
    research: [], sources: { sources: [], unassociated: [] },
  });
  expect(existsSync(filename)).toBe(false);
  saveResearchAllowance(true, 5);
  discover();
  const id = identifySource(scope, first).sourceId;
  const read = reserveSourceRead(scope, id, "read-helper");
  expect(read.status).toBe("pending");
  if (read.status !== "pending") throw new Error(read.detail);
  finishSourceRead(read.id, { status: "read", excerpt: "Catalogue detail.", accessedUrl: first.url });
  const legacy = new Database(filename);
  legacy.exec("ALTER TABLE research_searches DROP COLUMN subagentId; ALTER TABLE research_source_attempts DROP COLUMN subagentId");
  legacy.close();
  const saved = readFileSync(filename);
  expect(researchAllowance()).toMatchObject({ reservedToday: 1 });
  expect(researchEvidence(scope.agentId)).toMatchObject([{ subagentId: null }]);
  expect(sourceEvidence(scope.agentId).sources[0]).toMatchObject({
    sourceId: id, attempts: [{ id: read.id, excerpt: "Catalogue detail.", subagentId: null }],
  });
  expect(readFileSync(filename)).toEqual(saved);

  expect(citeSource(scope, id, read.id, "Catalogue detail.", "cite-helper")).toMatchObject({ status: "cited" });
  expect(sourceEvidence(scope.agentId).sources[0].attempts).toMatchObject([
    { id: read.id, subagentId: null }, { status: "cited", subagentId: "cite-helper" },
  ]);
});

it("migrates legacy text-only unknown searches into the durable typed outcome field", () => {
  saveResearchAllowance(true, 5);
  const original = reserveResearch(scope, "Legacy uncertain query");
  finishResearch(original.id, { status: "failed", detail: `${unknownResearchOutcome} Old row.` });
  const legacy = new Database(filename);
  legacy.exec("ALTER TABLE research_searches DROP COLUMN outcome; ALTER TABLE research_searches DROP COLUMN retryAfterAt");
  legacy.close();

  const blocked = reserveResearch(scope, "Legacy uncertain query");
  expect(blocked.status).toBe("blocked");
  expect(researchEvidence(scope.agentId, [scope.jobId])).toMatchObject([
    { id: blocked.id, status: "blocked", outcome: "not-dispatched" },
    { id: original.id, status: "failed", outcome: "unknown", detail: expect.stringContaining("Old row") },
  ]);
});

it("uses exact work identities and retains all repeated discoveries and attempt accounting", () => {
  saveResearchAllowance(true, 10);
  const originalSearch = discover();
  const repeatedSearch = discover(scope, [{ ...first, title: "Later title" }, first]);
  const otherChat = { ...scope, conversationId: "other-chat" };
  discover(otherChat);
  const id = identifySource(scope, first).sourceId;
  const otherId = identifySource(otherChat, first).sourceId;
  const secondId = identifySource(scope, second).sourceId;
  const accepted = reserveSourceRead(scope, id, "read-helper");
  expect(accepted).toMatchObject({ status: "pending", source: { ...first, sourceId: id }, permittedUrls: [first.url, second.url] });
  if (accepted.status !== "pending") throw new Error(accepted.detail);
  expect(citeSource(scope, id, accepted.id, "Pending")).toMatchObject({ status: "blocked" });
  finishSourceRead(accepted.id, { status: "read", excerpt: "Verified prices", accessedUrl: first.url });
  expect(citeSource(scope, secondId, accepted.id, "Wrong source")).toMatchObject({ status: "blocked" });
  expect(citeSource(otherChat, otherId, accepted.id, "Wrong conversation")).toMatchObject({ status: "blocked" });
  const otherAgent = { ...scope, agentId: "other" };
  const otherJob = { ...scope, jobId: "other-job" };
  expect(reserveSourceRead(otherAgent, id)).toMatchObject({ status: "blocked" });
  expect(reserveSourceRead(otherJob, id)).toMatchObject({ status: "blocked" });
  expect(reserveSourceRead(otherChat, id)).toMatchObject({ status: "blocked" });
  for (let i = 0; i < 30; i++) {
    expect(citeSource(scope, id, accepted.id, "Verified prices")).toMatchObject({ status: "cited", marker: `[[source:${id}]]` });
  }
  expect(citeSource(scope, id, accepted.id, "Limit")).toMatchObject({ status: "blocked", detail: expect.stringContaining("limit") });
  for (let i = 0; i < 7; i++) {
    expect(reserveSourceRead(scope, null)).toMatchObject({ status: "blocked" });
  }
  expect(reserveSourceRead(scope, id)).toMatchObject({ status: "blocked", detail: expect.stringContaining("limit") });
  expect(reserveSourceRead(otherChat, otherId)).toMatchObject({ status: "pending" });
  const evidence = researchAndSourceEvidence(scope.agentId, [scope.jobId]);
  expect(evidence.research).toHaveLength(3);
  const record = evidence.sources?.sources.find(row => row.sourceId === id);
  expect(record).toMatchObject({
    ...first, discoveries: [{ searchId: Number(originalSearch) }, { searchId: Number(repeatedSearch) }],
  });
  expect(record?.attempts.filter(row => row.status === "cited")).toHaveLength(30);
  expect(evidence.sources?.unassociated.filter(row => row.conversationId === scope.conversationId)).toHaveLength(7);
  expect(researchAndSourceEvidence(otherAgent.agentId, [scope.jobId]).sources?.sources).toEqual([]);
  saveResearchAllowance(false, 10);
  expect(citeSource(scope, id, accepted.id, "Revoked")).toMatchObject({ status: "blocked", detail: expect.stringContaining("not authorized") });
  expect(reserveSourceRead(otherChat, otherId)).toMatchObject({ status: "blocked", detail: expect.stringContaining("not authorized") });
});

it("retains research evidence when modern source evidence is unavailable", () => {
  saveResearchAllowance(true, 5);
  discover();
  const db = new Database(filename);
  db.exec("ALTER TABLE research_source_attempts DROP COLUMN excerpt");
  db.close();
  const snapshot = researchAndSourceEvidence(scope.agentId, [scope.jobId]);
  expect(snapshot.research).toMatchObject([{ status: "succeeded" }]);
  expect(snapshot.sources).toBeNull();
  chmodSync(filename, 0o644);
  expect(() => researchAllowance()).toThrow("private local file");
  expect(() => researchAndSourceEvidence(scope.agentId, [scope.jobId])).toThrow("private local file");
});
