import { capabilityScopeDigest, migrateAgentCapabilitySchema } from "../../commerce/agent-capabilities.js";
import { withCommercialJobs } from "../../commerce/team-dispatch.js";
import { offerBusinessWork as persistBusinessWork, businessWorkCapabilityScope, type BusinessWork, type WorkOffer } from "../../commerce/work-claims.js";

/** Give fixture Jobs an explicit exact-scope qualification without creating production evidence. */
export function offerQualifiedBusinessWork(managerId: string, work: WorkOffer) {
  const offered = persistBusinessWork(managerId, work);
  for (const agentId of work.eligible) qualifyBusinessWork(agentId, work);
  return offered;
}

export function qualifyBusinessWork(agentId: string, work: Pick<WorkOffer, "businessId" | "subject" | "action" | "revision" | "prompt" | "contract"> | BusinessWork) {
  const scope = businessWorkCapabilityScope(agentId, work);
  withCommercialJobs(agentId, (_jobs, db) => {
    migrateAgentCapabilitySchema(db);
    const now = Date.now();
    const expiresAt = Number.MAX_SAFE_INTEGER;
    const digest = capabilityScopeDigest(scope);
    db.prepare(`INSERT INTO agent_capability_scopes(scope_hash,scope_json,status,reason,expires_at,production_uses,updated_at)
      VALUES(?,?,'qualified','Synthetic test fixture only',?,0,?)
      ON CONFLICT(scope_hash) DO UPDATE SET status='qualified',reason='Synthetic test fixture only',expires_at=excluded.expires_at,
      production_uses=0,updated_at=excluded.updated_at`).run(digest, JSON.stringify(scope), expiresAt, now);
    db.prepare(`INSERT INTO agent_capability_lifecycle(scope_hash,status,reason,next_assessment_at,retry_count,updated_at)
      VALUES(?,'qualified','Synthetic test fixture only',?,0,?) ON CONFLICT(scope_hash) DO UPDATE SET
      status='qualified',reason='Synthetic test fixture only',next_assessment_at=excluded.next_assessment_at,retry_count=0,updated_at=excluded.updated_at`)
      .run(digest, expiresAt, now);
  });
}
