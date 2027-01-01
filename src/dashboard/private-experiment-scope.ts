import type { IncomingMessage } from "node:http";
import type { ReviewAuthority } from "../conversations/command-execution.js";
import { localOwnerSession, type AllocationAuthority } from "../conversations/command-approval.js";
import type { PrivateExperimentScopeResolver } from "./private-experiment-route.js";

/** Operator-configured Business for this dashboard process. Never read from a request. */
export type PinnedBusinessScope = Readonly<{ workspaceId: string; businessId: string; businessReference: string }>;

export type PrivateExperimentScopeSources = Readonly<{
  allocationAuthority?: AllocationAuthority;
  reviewAuthority?: ReviewAuthority;
  business?: PinnedBusinessScope;
}>;

function trimmed(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value === value.trim();
}

/**
 * Composes the existing authenticated Owner checks into a private-experiment scope.
 * Returns undefined when any source is missing, so the route keeps denying.
 * Every grant must come from the authority sources, never from request headers or body.
 */
export function privateExperimentScopeResolver(sources: PrivateExperimentScopeSources): PrivateExperimentScopeResolver | undefined {
  const { allocationAuthority, reviewAuthority, business } = sources;
  if (!allocationAuthority || !reviewAuthority || !business) return undefined;
  if (![business.workspaceId, business.businessId, business.businessReference].every(trimmed)) return undefined;
  const { workspaceId, businessId, businessReference } = business;
  return async (request: IncomingMessage) => {
    try {
      const { ownerRef: ownerId, authorityRevision, lockdownClear } = localOwnerSession({ request, authority: allocationAuthority });
      if (lockdownClear !== true || !trimmed(authorityRevision) || !trimmed(ownerId)) return null;
      if (reviewAuthority.owner(request) !== ownerId) return null;
      if (reviewAuthority.canRead(ownerId, businessId) !== true || reviewAuthority.allows(ownerId, businessId) !== true) return null;
      return { ownerId, workspaceId, businessId, authorizationRevision: authorityRevision, businessReference };
    } catch {
      return null;
    }
  };
}
