import type { IncomingMessage } from "node:http";
import type { ReviewAuthority } from "./command-execution.js";

export type CommandAccess = {
  request: IncomingMessage;
  reviewAuthority?: ReviewAuthority;
};

// Read permission is independent of the executor lease, spending caps and
// rollout flags. Only a trusted runtime can authenticate the current request.
export function reviewReader(canonicalArgs: string, access?: CommandAccess): string | undefined {
  try {
    if (!access?.reviewAuthority) return;
    const { ownerRef, businessId } = JSON.parse(canonicalArgs);
    if (typeof ownerRef !== "string" || !ownerRef.trim() || typeof businessId !== "string" || !businessId.trim()) return;
    const authority = access.reviewAuthority;
    if (authority.owner(access.request) === ownerRef && authority.canRead(ownerRef, businessId) === true) return ownerRef;
  } catch { /* An unavailable session or malformed binding is private. */ }
}

export function canReadOperation(type: string, canonicalArgs: string, access?: CommandAccess) {
  if (type === "business_review") return Boolean(reviewReader(canonicalArgs, access));
  return true;
}
