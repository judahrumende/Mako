import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { operationStore } from "../commerce/commercial-store.js";
import { ventureInventoryRoute } from "../dashboard/venture-inventory-route.js";

let home: string;
let server: Server;
let origin: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "venture-inventory-route-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void ventureInventoryRoute({ request, response, pathname: url.pathname, searchParams: url.searchParams } as never).then(result => {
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

it("keeps a missing venture ledger unknown instead of reporting zero", async () => {
  const before = files();
  const response = await fetch(`${origin}/api/home/venture-inventory?scope=portfolio`);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ availability: "unavailable", coverage: "unavailable", revision: null, recordedCounts: null });
  expect(files()).toEqual(before);
});

it("reports exact persisted state counts as recorded rows only, not portfolio-complete totals", async () => {
  operationStore(true, db => db.exec(`CREATE TABLE ventures(id TEXT PRIMARY KEY,state TEXT NOT NULL,startedAt INTEGER NOT NULL,retiredAt INTEGER);
    INSERT INTO ventures VALUES('a','active',10,NULL),('b','profitable',20,NULL),('c','retired',30,40),('d','retired',50,60);`));
  const before = files();
  const response = await fetch(`${origin}/api/home/venture-inventory?scope=portfolio`);
  const body = await response.json() as Record<string, any>;
  expect(response.status).toBe(200);
  expect(body).toMatchObject({ availability: "partial", coverage: "recorded-rows-only",
    recordedCounts: { total: 4, active: 1, profitable: 1, retired: 2 } });
  expect(body.coverageReason).toMatch(/no durable completeness marker/i);
  expect(body.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(files()).toEqual(before);
  expect(JSON.stringify(body)).not.toMatch(/Cents|weeklyNet|receipt|finance/i);

  const scoped = await (await fetch(`${origin}/api/home/venture-inventory?scope=business&businessId=c`)).json();
  expect(scoped).toMatchObject({ scope: { kind: "business", businessId: "c" }, availability: "partial",
    recordedCounts: { total: 1, active: 0, profitable: 0, retired: 1 } });
  expect(JSON.stringify(scoped)).not.toContain('"a"');
});

it("rejects implicit and cross-scope input and mutating requests", async () => {
  expect((await fetch(`${origin}/api/home/venture-inventory`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/venture-inventory?scope=portfolio&businessId=a`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/venture-inventory?scope=business&businessId=bad/id`)).status).toBe(400);
  expect((await fetch(`${origin}/api/home/venture-inventory?scope=portfolio`, { method: "POST" })).status).toBe(403);
});

it("leaves a missing Business unknown instead of presenting a scoped zero", async () => {
  operationStore(true, db => db.exec("CREATE TABLE ventures(id TEXT,state TEXT,startedAt INTEGER,retiredAt INTEGER);"));
  const body = await (await fetch(`${origin}/api/home/venture-inventory?scope=business&businessId=missing`)).json() as Record<string, any>;
  expect(body).toMatchObject({ availability: "unavailable", coverage: "unavailable", recordedCounts: null });
  expect(body.coverageReason).toMatch(/absence does not establish zero/i);
});

it("invalidates recorded counts for future, contradictory, or duplicate lifecycle evidence", async () => {
  operationStore(true, db => db.exec(`CREATE TABLE ventures(id TEXT,state TEXT,startedAt INTEGER,retiredAt INTEGER);
    INSERT INTO ventures VALUES('future','active',9999999999999,NULL),('contradiction','retired',10,NULL),('duplicate','active',10,NULL),('duplicate','active',10,NULL);`));
  const body = await (await fetch(`${origin}/api/home/venture-inventory?scope=portfolio`)).json() as Record<string, any>;
  expect(body).toMatchObject({ availability: "partial", coverage: "recorded-rows-only", recordedCounts: null });
  expect(body.coverageReason).toMatch(/duplicate persisted venture identities/i);
});

it("rejects rows without nonempty stable identities", async () => {
  operationStore(true, db => db.exec(`CREATE TABLE ventures(id TEXT,state TEXT,startedAt INTEGER,retiredAt INTEGER);
    INSERT INTO ventures VALUES(NULL,'active',10,NULL),('','retired',20,30);`));
  const body = await (await fetch(`${origin}/api/home/venture-inventory?scope=portfolio`)).json() as Record<string, any>;
  expect(body).toMatchObject({ availability: "partial", recordedCounts: null });
  expect(body.coverageReason).toMatch(/stable nonempty identity/i);
});
