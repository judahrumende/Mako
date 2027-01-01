import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";
import { privateExperimentScopeResolver, type PinnedBusinessScope } from "../dashboard/private-experiment-scope.js";
import type { ReviewAuthority } from "../conversations/command-execution.js";
import type { AllocationAuthority } from "../conversations/command-approval.js";

vi.mock("../dashboard/dashboard-runtime.js", () => ({ startDashboardRuntime: () => {} }));

const business: PinnedBusinessScope = { workspaceId: "main", businessId: "business-a", businessReference: "ref-business-a" };
const current = () => ({
  ownerRef: "owner-a", sessionRef: "session-a", authorityRevision: "rev-1", localOwner: true, sessionValid: true,
  lockdownClear: true, activeExecutor: true, enabled: true, limitCents: 0, validUntil: Date.now() + 60_000,
  scope: { kind: "portfolio" as const },
});

let home: string;
let server: Server | undefined;
let access: Record<string, unknown> | undefined;
let viewer: string | undefined;
let readable: boolean;
let allowed: boolean;

const allocation: AllocationAuthority = { read: () => access as ReturnType<AllocationAuthority["read"]> };
const review: ReviewAuthority = {
  owner: () => viewer,
  canRead: (owner, id) => readable && owner === viewer && id === business.businessId,
  allows: (owner, id) => allowed && owner === viewer && id === business.businessId,
};

async function start(options: Parameters<typeof createDashboardServer>[0]) {
  server = createDashboardServer(options);
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing address");
  return `http://127.0.0.1:${address.port}`;
}
const listUrl = (query = "workspaceId=main&businessId=business-a") => `/api/private-experiments?${query}`;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "private-experiment-scope-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  access = current();
  viewer = "owner-a";
  readable = allowed = true;
});
afterEach(async () => {
  if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); server = undefined; }
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("grants the pinned Business only when the current local Owner is authorized for it", async () => {
  const origin = await start({ allocationAuthority: allocation, reviewAuthority: review, privateExperimentBusiness: business });
  const response = await fetch(origin + listUrl());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ experiments: [] });
});

it("denies with no authority source configured, as the production startup does", async () => {
  const origin = await start({});
  expect((await fetch(origin + listUrl())).status).toBe(403);
});

it("denies when any single authority source or the pinned Business is missing", async () => {
  expect(privateExperimentScopeResolver({ reviewAuthority: review, business })).toBeUndefined();
  expect(privateExperimentScopeResolver({ allocationAuthority: allocation, business })).toBeUndefined();
  expect(privateExperimentScopeResolver({ allocationAuthority: allocation, reviewAuthority: review })).toBeUndefined();
  expect(privateExperimentScopeResolver({ allocationAuthority: allocation, reviewAuthority: review,
    business: { ...business, businessReference: " " } })).toBeUndefined();
  const origin = await start({ allocationAuthority: allocation, reviewAuthority: review });
  expect((await fetch(origin + listUrl())).status).toBe(403);
});

it("treats caller-supplied identity headers as no proof", async () => {
  const origin = await start({ privateExperimentBusiness: business });
  const response = await fetch(origin + listUrl(), { headers: { "x-owner-ref": "owner-a", "x-business-id": "business-a" } });
  expect(response.status).toBe(403);
});

it.each([
  ["no session owner", () => { viewer = undefined; }],
  ["a different session owner", () => { viewer = "owner-b"; }],
  ["an unavailable session", () => { access = { ...access, sessionValid: false }; }],
  ["a non-local Owner", () => { access = { ...access, localOwner: false }; }],
  ["a stale authorization", () => { access = { ...access, validUntil: Date.now() - 1 }; }],
  ["a lockdown", () => { access = { ...access, lockdownClear: false }; }],
  ["an empty authority revision", () => { access = { ...access, authorityRevision: "" }; }],
  ["a non-portfolio scope", () => { access = { ...access, scope: { kind: "business" } }; }],
  ["an access read for another Owner", () => { access = { ...access, ownerRef: "owner-b" }; }],
  ["no Business membership", () => { readable = false; }],
  ["no Business permission", () => { allowed = false; }],
])("denies %s", async (_name, change) => {
  change();
  const origin = await start({ allocationAuthority: allocation, reviewAuthority: review, privateExperimentBusiness: business });
  expect((await fetch(origin + listUrl())).status).toBe(403);
});

it("denies a caller that names another Business in the query", async () => {
  const origin = await start({ allocationAuthority: allocation, reviewAuthority: review, privateExperimentBusiness: business });
  expect((await fetch(origin + listUrl("workspaceId=main&businessId=business-b"))).status).toBe(403);
});

it("denies forwarded requests even with valid authority", async () => {
  const origin = await start({ allocationAuthority: allocation, reviewAuthority: review, privateExperimentBusiness: business });
  expect((await fetch(origin + listUrl(), { headers: { forwarded: "for=203.0.113.9" } })).status).toBe(403);
});

it("fails closed when an authority source throws", async () => {
  const throwing: AllocationAuthority = { read: () => { throw Error("session store unavailable"); } };
  const origin = await start({ allocationAuthority: throwing, reviewAuthority: review, privateExperimentBusiness: business });
  expect((await fetch(origin + listUrl())).status).toBe(403);
});

it("exposes only the verified Business identifiers on the Business page and clears them on revocation", async () => {
  const read = vi.fn(allocation.read);
  const origin = await start({ allocationAuthority: { read }, reviewAuthority: review, privateExperimentBusiness: business });
  const page = () => fetch(origin + "/workspace?business=1").then(response => response.text());
  const html = await page();
  expect(read).toHaveBeenCalledTimes(1);
  expect(html).toContain('name="archipelago-private-experiment-scope" content="{&quot;workspaceId&quot;:&quot;main&quot;,&quot;businessId&quot;:&quot;business-a&quot;}"');
  for (const secret of ["session-a", "owner-a", "rev-1", business.businessReference]) expect(html).not.toContain(secret);
  expect(await (await fetch(origin + "/workspace")).text()).not.toContain("archipelago-private-experiment-scope");
  readable = false;
  expect(await page()).not.toContain("archipelago-private-experiment-scope");
  expect((await fetch(origin + listUrl())).status).toBe(403);
});

it("checks the authorization revision again after reading the plan body", async () => {
  const initial = current();
  const read = vi.fn(() => ({ ...initial, authorityRevision: "rev-2" })).mockReturnValueOnce(initial);
  const origin = await start({ allocationAuthority: { read }, reviewAuthority: review, privateExperimentBusiness: business });
  const save = () => fetch(origin + "/api/private-experiments", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ workspaceId: "main", businessId: "business-a", requestId: "private-1",
      hypothesis: "A parser identifies missing rows.", exclusions: ["No network"], successMeasure: "All rows match.",
      stopCondition: "Stop on any mismatch.", costCeilingMinor: 0, currency: "AUD", expiresAt: Date.now() + 86_400_000 }),
  });
  expect((await save()).status).toBe(403);
  expect(await (await fetch(origin + listUrl())).json()).toMatchObject({ experiments: [] });
  expect((await save()).status).toBe(201);
  expect((await (await fetch(origin + listUrl())).json()).experiments).toHaveLength(1);
});
