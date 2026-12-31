import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { agentDirectory } from "../fleet-paths.js";
import { stateFile } from "../local-config.js";
import { localReadOrMutation, sameLocalOrigin, sendJson, type RouteContext } from "./dashboard-http.js";

export const homeSummaryProvenancePath = "/api/home/provenance";
type JobState = "queued" | "running" | "succeeded" | "failed" | "needs_review";
type SummaryJobRow = {
  id: string; state: string; startedAt: number | null; finishedAt: number | null;
  lastEventAt: number | null; lastObservedAt: number | null;
};
type TablePresence = "present" | "missing" | "unavailable";

export interface HomeSummaryProvenanceResponse {
  version: 1;
  observedAt: number;
  consequentialChanges: {
    availability: "unavailable";
    summary: null;
    source: string | null;
    coverageReason: string;
  };
  chiefSummary: {
    availability: "partial" | "unavailable";
    source: "agent_jobs" | null;
    revision: string | null;
    coverage: "current-records-only" | "unavailable";
    coverageReason: string;
    recordedCounts: { total: number; queued: number; running: number; needsReview: number; succeeded: number; failed: number } | null;
    summary: string | null;
    latestRecordedAt: number | null;
    evidenceSources: { agentJobs: TablePresence; jobTransitions: TablePresence; chiefActivity: TablePresence; historicalGaps: TablePresence };
    historicalGapCategories: string[] | null;
  };
}

const unknownSources: { agentJobs: TablePresence; jobTransitions: TablePresence; chiefActivity: TablePresence; historicalGaps: TablePresence } = {
  agentJobs: "unavailable", jobTransitions: "unavailable", chiefActivity: "unavailable", historicalGaps: "unavailable",
};
function unavailableResponse(
  observedAt: number,
  reason: string,
  evidenceSources = unknownSources,
): HomeSummaryProvenanceResponse {
  return {
    version: 1, observedAt,
    consequentialChanges: {
      availability: "unavailable", summary: null, source: null,
      coverageReason: "No durable owner-scoped consequential-change ledger with complete-history coverage and cause identity was found.",
    },
    chiefSummary: {
      availability: "unavailable", source: null, revision: null, coverage: "unavailable", coverageReason: reason,
      recordedCounts: null, summary: null, latestRecordedAt: null,
      evidenceSources,
      historicalGapCategories: null,
    },
  };
}

/** Reads only current job-state fields; prompt, output, config, and provider data are never selected. */
export function readHomeSummaryProvenance(observedAt = Date.now()): HomeSummaryProvenanceResponse {
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > 8.64e15) throw Error("Invalid observation time.");
  let db: Database.Database | undefined;
  try {
    db = new Database(stateFile(agentDirectory("chief-of-staff")), { readonly: true, fileMustExist: true, timeout: 100 });
    return db.transaction(() => {
      const tables = new Set(db!.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
      const present = (name: string): TablePresence => tables.has(name) ? "present" : "missing";
      const evidenceSources = { agentJobs: present("agent_jobs"), jobTransitions: present("job_transitions"),
        chiefActivity: present("chief_activity"), historicalGaps: present("job_evidence_gaps") };
      if (!tables.has("agent_jobs")) return unavailableResponse(observedAt, "The Chief agent job table is unavailable.", evidenceSources);
      const columns = new Set(db!.prepare<[], { name: string }>("PRAGMA table_info(agent_jobs)").all().map(row => row.name));
      const safeTime = (column: string, alias: string) => columns.has(column) ? `${column} AS ${alias}` : `NULL AS ${alias}`;
      const rows = db!.prepare<[], SummaryJobRow>(`SELECT id,state,
        ${safeTime("started_at", "startedAt")},${safeTime("finished_at", "finishedAt")},
        ${safeTime("transition_at", "lastEventAt")},${safeTime("observed_at", "lastObservedAt")}
        FROM agent_jobs ORDER BY id`).all();
      const ids = new Set<string>();
      let invalid = false;
      for (const row of rows) {
        if (typeof row.id !== "string" || !row.id.trim() || ids.has(row.id) ||
            !["queued", "running", "succeeded", "failed", "needs_review"].includes(row.state)) invalid = true;
        ids.add(row.id);
        for (const at of [row.startedAt, row.finishedAt, row.lastEventAt, row.lastObservedAt]) {
          if (at !== null && (!Number.isSafeInteger(at) || at < 0 || at > observedAt)) invalid = true;
        }
      }
      const categories = tables.has("job_evidence_gaps")
        ? [...new Set(db!.prepare<[], { category: string }>("SELECT category FROM job_evidence_gaps ORDER BY category").all().map(row => row.category))]
        : null;
      const latestRecordedAt = rows.flatMap(row => [row.startedAt, row.finishedAt, row.lastEventAt, row.lastObservedAt])
        .filter((at): at is number => Number.isSafeInteger(at) && at! <= observedAt)
        .reduce<number | null>((latest, at) => latest === null || at > latest ? at : latest, null);
      const counts = rows.reduce((result, row) => {
        result.total++;
        if (row.state === "queued") result.queued++;
        else if (row.state === "running") result.running++;
        else if (row.state === "needs_review") result.needsReview++;
        else if (row.state === "succeeded") result.succeeded++;
        else if (row.state === "failed") result.failed++;
        return result;
      }, { total: 0, queued: 0, running: 0, needsReview: 0, succeeded: 0, failed: 0 });
      const revision = createHash("sha256").update(JSON.stringify([rows, evidenceSources, categories])).digest("hex");
      const reason = invalid
        ? "Current Chief job rows contain invalid identities, states, or future timestamps; recorded counts are unknown."
        : "Counts cover current agent_jobs rows only. The source has no durable completeness marker for all Chief history.";
      const summary = invalid ? null : `Recorded Chief job rows: ${counts.total} total; ${counts.queued} queued, ${counts.running} running, ${counts.needsReview} needing review, ${counts.succeeded} succeeded, and ${counts.failed} failed.`;
      return {
        ...unavailableResponse(observedAt, reason),
        chiefSummary: {
          availability: "partial" as const,
          source: "agent_jobs" as const,
          revision,
          coverage: "current-records-only" as const,
          coverageReason: reason,
          recordedCounts: invalid ? null : counts,
          summary,
          latestRecordedAt: invalid ? null : latestRecordedAt,
          evidenceSources,
          historicalGapCategories: categories,
        },
      };
    })();
  } catch {
    return unavailableResponse(observedAt, "The Chief job evidence could not be read consistently.");
  } finally {
    db?.close();
  }
}

export async function homeSummaryProvenanceRoute({ request, response, pathname, searchParams }: RouteContext): Promise<void | false> {
  if (pathname !== homeSummaryProvenancePath) return false;
  if (!localReadOrMutation(request) || request.headers.origin && !sameLocalOrigin(request) || request.headers["sec-fetch-site"] === "cross-site")
    return sendJson(response, 403, { error: "Local access only." });
  if (request.method !== "GET") return sendJson(response, 405, { error: "Home provenance is read-only." });
  if ([...searchParams.keys()].length) return sendJson(response, 400, { error: "Home provenance does not accept query parameters." });
  try { return sendJson(response, 200, readHomeSummaryProvenance()); }
  catch { return sendJson(response, 400, { error: "Invalid observation time." }); }
}
