import { createHash } from "node:crypto";

export type OwnerDecisionEvidence = {
  sourceId: string;
  cause: string;
  scope: string;
  kind: string;
  verifiedAt: number;
  affected: readonly { kind: string; id: string }[];
  risk: string;
  reservation?: string;
  authority?: string;
  reconciliation?: string;
  evidenceNeeded?: string;
  action: { label: string; href: string };
};

export type OwnerDecision = {
  id: string;
  cause: string;
  scope: string;
  kinds: string[];
  verifiedAt: number;
  sourceIds: string[];
  affected: { kind: string; id: string }[];
  risk: string;
  reservation?: string;
  authority?: string;
  reconciliation?: string;
  evidenceNeeded?: string;
  action: { label: string; href: string };
};

function validEvidence(item: OwnerDecisionEvidence) {
  if (![item.sourceId, item.cause, item.scope, item.kind, item.risk, item.action.label]
    .every(value => typeof value === "string" && value.trim().length > 0)) return false;
  if (!Number.isSafeInteger(item.verifiedAt) || item.verifiedAt < 0 || !Array.isArray(item.affected)) return false;
  if (typeof item.action.href !== "string" || !item.action.href.startsWith("/") || item.action.href.startsWith("//")) return false;
  try { if (new URL(item.action.href, "http://mako.local").origin !== "http://mako.local") return false; }
  catch { return false; }
  return item.affected.every(ref => typeof ref.kind === "string" && ref.kind.trim() &&
    typeof ref.id === "string" && ref.id.trim());
}

function stableId(cause: string, scope: string) {
  const digest = createHash("sha256").update(JSON.stringify([cause, scope])).digest("hex").slice(0, 32);
  return `decision:${digest}`;
}

function newestBySource(items: readonly OwnerDecisionEvidence[]) {
  const sources = new Map<string, OwnerDecisionEvidence>();
  for (const item of items) {
    if (!validEvidence(item)) continue;
    const previous = sources.get(item.sourceId);
    if (!previous || item.verifiedAt > previous.verifiedAt) sources.set(item.sourceId, item);
  }
  return [...sources.values()];
}

export function projectOwnerDecisions(evidence: readonly OwnerDecisionEvidence[]): OwnerDecision[] {
  const groups = new Map<string, OwnerDecisionEvidence[]>();
  for (const item of newestBySource(evidence)) {
    const key = JSON.stringify([item.cause, item.scope]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups.values()].map(items => {
    const latest = [...items].sort((a, b) => b.verifiedAt - a.verifiedAt || a.sourceId.localeCompare(b.sourceId))[0]!;
    const affected = new Map<string, { kind: string; id: string }>();
    for (const item of items) for (const ref of item.affected) affected.set(JSON.stringify([ref.kind, ref.id]), ref);
    return {
      id: stableId(latest.cause, latest.scope), cause: latest.cause, scope: latest.scope,
      kinds: [...new Set(items.map(item => item.kind))].sort(),
      verifiedAt: Math.max(...items.map(item => item.verifiedAt)),
      sourceIds: items.map(item => item.sourceId).sort(),
      affected: [...affected.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)),
      risk: latest.risk, reservation: latest.reservation, authority: latest.authority,
      reconciliation: latest.reconciliation, evidenceNeeded: latest.evidenceNeeded, action: latest.action,
    };
  }).sort((a, b) => b.verifiedAt - a.verifiedAt || a.id.localeCompare(b.id));
}
