import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { salesService } from "../dashboard/sales-service.js";
import { communicationEligibility } from "../commerce/communication-mandate.js";

const homes: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
function home() {
  const h = mkdtempSync(join(tmpdir(), "mako-mandate-")); homes.push(h);
  vi.stubEnv("ARCHIPELAGO_HOME", h);
}
const scope = { businessId: "audit", seller: "seller@example.com", offerId: "audit-v1",
  recipients: ["buyer@example.net"], channel: "email", classes: ["introduction", "reply"],
  maxPerRecipient: 2, windowHours: 24, maxPerWindow: 10, expiresAt: 2_000_000_000_000 };
const evidence = { ...scope, recipient: "buyer@example.net", messageClass: "introduction",
  permission: "confirmed", lawful: true, platformAllowed: true, disclosure: true,
  owned: true, optedOut: false, termsUnchanged: true, fundsAvailable: true,
  lockdownClear: true, recipientCount: 0, windowCount: 0 };

it("requires explicit owner enablement, records revisions and invalidates revoked authority", async () => {
  home();
  expect((await salesService()).communicationMandate.enabled).toBe(false);
  await expect(salesService({ action: "communication-mandate", scope, revision: 0 })).rejects.toThrow();
  await salesService({ action: "communication-mandate", scope, revision: 0, approved: true });
  expect(communicationEligibility(evidence, 1, 1_900_000_000_000).allowed).toBe(true);
  await salesService({ action: "revoke-communication-mandate", businessId: "audit", seller: scope.seller, revision: 1 });
  expect(communicationEligibility(evidence, 1, 1_900_000_000_000).allowed).toBe(false);
  const state = (await salesService()).communicationMandate;
  expect(state.history.map(x => x.enabled)).toEqual([true, false]);
});

it("denies missing permissions, changed scope, expiry, opt-out and paused fleet", async () => {
  home();
  await salesService({ action: "communication-mandate", scope, revision: 0, approved: true });
  for (const change of [{ permission: "unknown" }, { optedOut: true }, { seller: "other@example.com" },
    { offerId: "other" }, { platformAllowed: false }, { disclosure: false }, { owned: false },
    { termsUnchanged: false }, { fundsAvailable: false }, { lockdownClear: false }, { recipientCount: 2 }]) {
    expect(communicationEligibility({ ...evidence, ...change }, 1, 1_900_000_000_000).allowed).toBe(false);
  }
  expect(communicationEligibility(evidence, 1, 2_000_000_000_000).allowed).toBe(false);
  const { pauseFleet } = await import("../state/fleet-state.js");
  pauseFleet(true);
  expect(communicationEligibility(evidence, 1, 1_900_000_000_000).allowed).toBe(false);
});

it("previews a hypothetical message without enabling authority and rejects stale edits", async () => {
  home();
  const preview = await salesService({ action: "preview-communication-mandate", scope });
  expect(preview.permitted.allowed).toBe(true);
  for (const denial of [preview.unknownPermission, preview.revoked, preview.paused, preview.lockdown, preview.expired]) {
    expect(denial.allowed).toBe(false);
  }
  expect((await salesService()).communicationMandate.history).toHaveLength(0);
  await salesService({ action: "communication-mandate", scope, revision: 0, approved: true });
  await expect(salesService({ action: "communication-mandate", scope, revision: 0, approved: true })).rejects.toThrow();
  await salesService({ action: "communication-mandate", scope: { ...scope, offerId: "audit-v2" }, revision: 1, approved: true });
  expect(communicationEligibility(evidence, 1, 1_900_000_000_000).allowed).toBe(false);
});
