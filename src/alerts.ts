import Database from "better-sqlite3";
import { agentDirectory, stateFile } from "./local-config.js";
import { admitRuntimeHostEffect, assertRuntimeHostPermitCurrent, hostEffectDigest, type HostEffectPermit } from "./continuity/host-coordinator.js";

export async function notifyPendingReview(id: string, endpoint: string, token: string, signal: AbortSignal): Promise<boolean> {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !token) {
    throw new Error("Configure an HTTPS alert destination and token.");
  }
  const db = new Database(stateFile(agentDirectory(id)), { fileMustExist: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'agent_alerts'").get()) return false;
    const alert = db.prepare(`SELECT job_id AS jobId, kind, checks FROM agent_alerts
      WHERE sent = 0 AND checks < 8 AND next_check <= ? ORDER BY next_check, rowid LIMIT 1`).get(Date.now()) as
      { jobId: string; kind: "needs_review" | "paused"; checks: number } | undefined;
    if (!alert) return false;
    const operationId = `alert:${hostEffectDigest({ id, jobId: alert.jobId, kind: alert.kind })}`;
    const digest = hostEffectDigest({ agentId: id, jobId: alert.jobId, kind: alert.kind, endpoint: url.origin + url.pathname });
    let permit: HostEffectPermit | undefined;
    try {
      permit = await admitRuntimeHostEffect(operationId, digest);
      if (permit) await assertRuntimeHostPermitCurrent(permit);
      const response = await fetch(url, {
        method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
          "Idempotency-Key": `${id}:${alert.jobId}:${alert.kind}` },
        body: JSON.stringify({ agentId: id, jobId: alert.jobId, kind: alert.kind }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Alert was not accepted.");
      if (permit) await assertRuntimeHostPermitCurrent(permit);
      db.prepare("UPDATE agent_alerts SET sent = 1 WHERE job_id = ? AND kind = ?").run(alert.jobId, alert.kind);
    } catch {
      if (!signal.aborted) {
        if (permit) {
          try { await assertRuntimeHostPermitCurrent(permit); }
          catch { return true; }
        }
        const checks = alert.checks + 1;
        db.prepare("UPDATE agent_alerts SET checks = ?, next_check = ? WHERE job_id = ? AND kind = ?")
          .run(checks, Date.now() + Math.min(900_000, 15_000 * 2 ** checks), alert.jobId, alert.kind);
        if (checks === 8) console.error(`Could not send the review alert for ${id} (${alert.jobId}).`);
      }
    }
    return true;
  } finally {
    db.close();
  }
}
