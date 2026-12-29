import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { operationStore } from "../commerce/commercial-store.js";
import { homeCoverageAvailability, homeEvidenceRoute } from "../dashboard/home-evidence-route.js";

let home: string;
let server: Server;
let origin: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "home-evidence-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void homeEvidenceRoute({ request, response, pathname: url.pathname, searchParams: url.searchParams } as never).then(result => {
      if (result === false && !response.writableEnded) { response.writeHead(404); response.end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test server address");
  origin = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  server.closeAllConnections();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const files = () => readdirSync(home).sort().map(name => [name, readFileSync(join(home, name))]);

it("does not mark mixed current and missing coverage fields fully current", () => {
  expect(homeCoverageAvailability("current")).toBe("partial");
  expect(homeCoverageAvailability("partial")).toBe("partial");
  expect(homeCoverageAvailability("unavailable")).toBe("unavailable");
});

it("returns explicit unknowns when the portfolio source is absent and performs a read-only GET", async () => {
  const before = files();
  const response = await fetch(`${origin}/api/home/evidence?scope=portfolio`);
  const body = await response.json() as Record<string, any>;
  expect(response.status).toBe(200);
  expect(body).toMatchObject({ source: { availability: "unavailable" },
    coverage: { availability: "unavailable", operatingAvailability: "unavailable", lifecycleAvailability: "unavailable",
      operatingCount: null, launchedCount: null, closedCount: null },
    performance: { availability: "unavailable", qualified: null, unassessedCount: null },
    consequentialChanges: { availability: "unavailable", items: [] },
    chiefSummary: { availability: "unavailable", text: null } });
  expect(files()).toEqual(before);
  expect(JSON.stringify(body)).not.toMatch(/Cents|currency|weeklyNet/i);
});

it("keeps incomplete live operating evidence unknown, scopes one Business, and never returns finance fields", async () => {
  operationStore(true, db => db.exec(`CREATE TABLE portfolio_admissions(
    businessId TEXT PRIMARY KEY,managerId TEXT,trial INTEGER,copyId TEXT,template TEXT,version TEXT,scope TEXT,
    openedAt INTEGER,closedAt INTEGER,purpose TEXT,place INTEGER,predecessor TEXT,enabled INTEGER);
    INSERT INTO portfolio_admissions VALUES('business-a','manager-a',1,'copy-a','template','v1','scope-a',0,NULL,'initial',1,NULL,1);
    INSERT INTO portfolio_admissions VALUES('business-b','manager-b',2,'copy-b','template','v1','scope-b',0,NULL,'addition',2,NULL,1);`));
  const before = files();
  const response = await fetch(`${origin}/api/home/evidence?scope=business&businessId=business-a`);
  const body = await response.json() as Record<string, any>;
  expect(response.status).toBe(200);
  expect(body.scope).toEqual({ kind: "business", businessId: "business-a" });
  expect(body.coverage).toMatchObject({ availability: "partial", operatingAvailability: "partial", lifecycleAvailability: "unavailable",
    operatingCount: null, launchedCount: null });
  expect(JSON.stringify(body)).not.toContain("business-b");
  expect(body.businesses).toEqual([{ businessId: "business-a", status: "unresolved", operating: null,
    openedAt: 0, closedAt: null, purpose: "initial" }]);
  expect(JSON.stringify(body)).not.toMatch(/Cents|currency|weeklyNet/i);
  expect(files()).toEqual(before);
});

it("rejects implicit, cross-scope, and mutating requests", async () => {
  expect((await fetch(`${origin}/api/home/evidence`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/evidence?scope=portfolio&businessId=business-a`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/evidence?scope=business&businessId=business-a&cursor=eyJzY29wZSI6InBvcnRmb2xpbyIsIm9mZnNldCI6MjUsInJldmlzaW9uIjoieCJ9`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/evidence?scope=portfolio`, { method: "POST" })).status).toBe(403);
});

it("binds its opaque page cursor to the exact scope and source revision", async () => {
  operationStore(true, db => {
    db.exec(`CREATE TABLE portfolio_admissions(
      businessId TEXT PRIMARY KEY,managerId TEXT,trial INTEGER,copyId TEXT,template TEXT,version TEXT,scope TEXT,
      openedAt INTEGER,closedAt INTEGER,purpose TEXT,place INTEGER,predecessor TEXT,enabled INTEGER);`);
    const insert = db.prepare(`INSERT INTO portfolio_admissions VALUES(?, ?, ?, ?, 'template','v1', ?,0,NULL,'initial',?,NULL,1)`);
    for (let i = 1; i <= 26; i++) insert.run(`business-${i}`, `manager-${i}`, i, `copy-${i}`, `scope-${i}`, i);
  });
  const first = await (await fetch(`${origin}/api/home/evidence?scope=portfolio`)).json() as Record<string, any>;
  expect(first.nextCursor).toBeTypeOf("string");
  const second = await fetch(`${origin}/api/home/evidence?scope=portfolio&cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(second.status).toBe(200);
  const page = await second.json();
  expect(page.nextCursor).toBeNull();
  expect(page.businesses).toHaveLength(1);
  expect(page.businesses[0].businessId).toBe("business-9");
  expect((await fetch(`${origin}/api/home/evidence?scope=business&businessId=business-1&cursor=${encodeURIComponent(first.nextCursor)}`)).status).toBe(400);
});

it("requires a refresh when the source changes between pages", async () => {
  operationStore(true, db => {
    db.exec(`CREATE TABLE portfolio_admissions(
      businessId TEXT PRIMARY KEY,managerId TEXT,trial INTEGER,copyId TEXT,template TEXT,version TEXT,scope TEXT,
      openedAt INTEGER,closedAt INTEGER,purpose TEXT,place INTEGER,predecessor TEXT,enabled INTEGER);`);
    const insert = db.prepare(`INSERT INTO portfolio_admissions VALUES(?, ?, ?, ?, 'template','v1', ?,0,NULL,'initial',?,NULL,1)`);
    for (let i = 1; i <= 26; i++) insert.run(`business-${i}`, `manager-${i}`, i, `copy-${i}`, `scope-${i}`, i);
  });
  const first = await (await fetch(`${origin}/api/home/evidence?scope=portfolio`)).json() as Record<string, any>;
  operationStore(true, db => db.prepare(`INSERT INTO portfolio_admissions VALUES(
    'business-27','manager-27',27,'copy-27','template','v1','scope-27',0,NULL,'initial',27,NULL,1)`).run());
  const stale = await fetch(`${origin}/api/home/evidence?scope=portfolio&cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(stale.status).toBe(409);
});
