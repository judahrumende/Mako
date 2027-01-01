import { expect, it } from "vitest";
import { projectOwnerDecisions, type OwnerDecisionEvidence } from "../owner-decision-projection.js";

it("keeps one stable decision per explicit cause and scope while refreshing evidence and affected lineage", () => {
  const first: OwnerDecisionEvidence = {
    sourceId: "provider:attempt-1", cause: "usage-unconfirmed", scope: "business:alpha",
    kind: "provider-usage", verifiedAt: 100, affected: [{ kind: "job", id: "job-1" }],
    risk: "Reserved usage is not confirmed.", action: { label: "Review usage", href: "/agents/alpha?tab=jobs#reviews" },
  };
  const second: OwnerDecisionEvidence = {
    ...first, sourceId: "provider:attempt-2", verifiedAt: 200,
    affected: [{ kind: "job", id: "job-2" }],
  };
  const refreshed = { ...first, verifiedAt: 300, affected: [{ kind: "job" as const, id: "job-1" }],
    reconciliation: "Usage lookup attempted; provider has not confirmed the charge." };

  const before = projectOwnerDecisions([first, second]);
  const after = projectOwnerDecisions([second, refreshed, first]);

  expect(before).toHaveLength(1);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({
    id: before[0]?.id,
    cause: "usage-unconfirmed",
    scope: "business:alpha",
    verifiedAt: 300,
    risk: "Reserved usage is not confirmed.",
    action: first.action,
    reconciliation: refreshed.reconciliation,
    affected: [
      { kind: "job", id: "job-1" },
      { kind: "job", id: "job-2" },
    ],
  });
});

it("does not merge distinct causes or scopes and rejects unsafe destinations", () => {
  const make = (sourceId: string, cause: string, scope: string): OwnerDecisionEvidence => ({
    sourceId, cause, scope, kind: "mail", verifiedAt: 100, affected: [{ kind: "effect", id: sourceId }],
    risk: "Delivery is unconfirmed.", action: { label: "Review mail", href: "/work?view=sales" },
  });
  const unsafe = { ...make("e3", "mail-uncertain", "business:alpha"), action: { label: "Open", href: "https://example.org" } };

  const projected = projectOwnerDecisions([
    make("e1", "mail-uncertain", "business:alpha"),
    make("e2", "mail-uncertain", "business:beta"),
    make("e4", "receipt-ambiguous", "business:alpha"),
    unsafe,
  ]);
  expect(projected).toHaveLength(3);
  expect(projected.every(item => item.action.href !== "https://example.org")).toBe(true);
});

it("fails closed on conflicting same-source snapshots with equal verification time", () => {
  const first: OwnerDecisionEvidence = {
    sourceId: "effect:mail-1", cause: "mail-uncertain", scope: "business:alpha", kind: "mail",
    verifiedAt: 500, affected: [{ kind: "effect", id: "mail-1" }], risk: "Delivery is uncertain.",
    reconciliation: "Mailbox lookup timed out.", action: { label: "Review mail", href: "/work?view=sales" },
  };
  const conflicting = { ...first, cause: "mail-revoked", risk: "Authority was revoked.",
    reconciliation: "Connector is disconnected.", action: { label: "Reconnect", href: "/settings#connections" } };
  const newer = { ...conflicting, verifiedAt: 501 };

  expect(projectOwnerDecisions([first, conflicting])).toEqual([]);
  expect(projectOwnerDecisions([conflicting, first])).toEqual([]);
  expect(projectOwnerDecisions([first, first])).toMatchObject([
    { cause: first.cause, sourceIds: [first.sourceId], risk: first.risk },
  ]);
  expect(projectOwnerDecisions([first, conflicting, newer])).toMatchObject([
    { cause: newer.cause, sourceIds: [newer.sourceId], risk: newer.risk, verifiedAt: newer.verifiedAt },
  ]);
});
