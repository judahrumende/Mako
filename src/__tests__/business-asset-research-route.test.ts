import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createDashboardServer } from "../dashboard/server.js";

let home: string;
let server: ReturnType<typeof createDashboardServer>;
let previousHome: string | undefined;
let previousFixture: string | undefined;

beforeEach(async () => {
  previousHome = process.env.ARCHIPELAGO_HOME;
  previousFixture = process.env.ARCHIPELAGO_FIXTURE_URL;
  home = mkdtempSync(join(tmpdir(), "mako-business-asset-route-"));
  process.env.ARCHIPELAGO_HOME = home;
  process.env.ARCHIPELAGO_FIXTURE_URL = "http://127.0.0.1:1";
  server = createDashboardServer({ disableBackgroundRuntime: true });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (previousHome === undefined) delete process.env.ARCHIPELAGO_HOME;
  else process.env.ARCHIPELAGO_HOME = previousHome;
  if (previousFixture === undefined) delete process.env.ARCHIPELAGO_FIXTURE_URL;
  else process.env.ARCHIPELAGO_FIXTURE_URL = previousFixture;
  rmSync(home, { recursive: true, force: true });
});

test("the Chief acquisitions route stays local, exact-scope and unable to submit a purchase effect", async () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected an ephemeral local dashboard port.");
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (path: string) => fetch(`${origin}${path}`);
  const post = (body: unknown, requestOrigin = origin) => fetch(`${origin}/api/business-asset-research`, {
    method: "POST", headers: { Origin: requestOrigin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  const page = await get("/chief/acquisitions");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("No seller contact or purchase authority");
  const fixtureOverview = await (await get("/api/business-asset-research")).json() as { fixture: boolean };
  expect(fixtureOverview.fixture).toBe(true);

  const denied = await post({ action: "grant", url: "https://assets.example/catalogue", role: "listing",
    expiresAt: Date.now() + 86_400_000, confirmReadOnly: true, confirmNoSellerContact: true, confirmNoPurchaseAuthority: true }, "https://remote.example");
  expect(denied.status).toBe(403);

  const missingConfirmation = await post({ action: "grant", url: "https://assets.example/catalogue", role: "listing",
    expiresAt: Date.now() + 86_400_000, confirmReadOnly: true, confirmNoSellerContact: false, confirmNoPurchaseAuthority: true });
  expect(missingConfirmation.status).toBe(400);

  const granted = await post({ action: "grant", url: "https://assets.example/catalogue", role: "listing",
    expiresAt: Date.now() + 86_400_000, confirmReadOnly: true, confirmNoSellerContact: true, confirmNoPurchaseAuthority: true });
  expect(granted.status).toBe(200);
  const grantData = await granted.json() as { source: { id: string; revision: number; spendCapAudCents: number }; overview: { enabled: boolean } };
  expect(grantData.source.spendCapAudCents).toBe(0);
  expect(grantData.overview.enabled).toBe(true);

  const purchase = await post({ action: "purchase", sourceId: grantData.source.id, amountAudCents: 100 });
  expect(purchase.status).toBe(400);
  const revoked = await post({ action: "revoke", id: grantData.source.id, revision: grantData.source.revision });
  expect(revoked.status).toBe(200);
  expect((await revoked.json() as { source: { state: string } }).source.state).toBe("revoked");
});
