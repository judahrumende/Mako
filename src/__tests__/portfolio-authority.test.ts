import Database from "better-sqlite3";
import { Worker } from "node:worker_threads";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { authority } from "../commerce/authority.js";

const team = { businessId: "audit", managerId: "mira" };
const old = { ...team, chiefId: "mira", workerIds: ["writer"], ledgerId: "audit-books",
  evidence: "Delegation 32", pending: [{ effectId: "charge", amountCents: 100 }] };
const legacy = { chiefId: "original", reserveAudCents: 1200, monthlyAudCents: 600, teams: [old] };
const reserve = { action: "reserve", ...team, effectId: "one", amountCents: 500 };

it("previews without writes, verifies the exact manifest and rolls back before new operations", () => {
  const a = authority(new Database(":memory:"));
  const before = a.snapshot();
  const { digest } = a.apply({ action: "preview", legacy });
  expect(a.snapshot()).toEqual(before);
  expect(() => a.apply({ action: "migrate", legacy: { ...legacy, monthlyAudCents: 0 }, digest })).toThrow(/preview/);
  const migrated = a.apply({ action: "migrate", legacy, digest });
  expect(migrated).toMatchObject({ version: 1, chiefId: "original", teams: [{ ...team, ledgerId: "audit-books", agentIds: ["writer"] }],
    mandate: { availableCents: 500, protectedCents: 1200 }, history: [{ source: legacy }] });
  expect(() => a.apply({ action: "protect", protectedCents: 1000, evidence: "Owner" })).toThrow();
  expect(a.apply({ action: "rollback", digest })).toMatchObject({ version: 0, teams: [], history: [{ source: legacy }, { action: "rollback" }] });
  expect(a.snapshot().mandate.availableCents).toBe(0);
  expect(() => a.apply({ action: "onboard", ...team })).toThrow(/Restore/);
  expect(() => a.apply({ action: "preview", legacy: { ...legacy, monthlyAudCents: 1000 } })).toThrow(/Restore/);
  a.apply({ action: "migrate", legacy, digest });
  a.apply(reserve);
  expect(() => a.apply({ action: "rollback", digest })).toThrow(/unsafe/);
  expect(() => a.apply({ ...reserve, effectId: "two", amountCents: 1 })).toThrow(/allowance/);
});

it("refuses ambiguous relationships, duplicated financial scopes and effects", () => {
  const a = authority(new Database(":memory:"));
  const second = { ...old, businessId: "stock", ledgerId: "stock-books", chiefId: "sol", managerId: "sol", workerIds: [], pending: [] };
  for (const extra of [{ workerIds: ["writer"] }, { workerIds: ["original"] }, { chiefId: "unknown" },
    { ledgerId: old.ledgerId }, { pending: old.pending }, { credentials: "must not persist" }]) {
    expect(() => a.apply({ action: "preview", legacy: { ...legacy, teams: [old, { ...second, ...extra }] } })).toThrow();
  }
  expect(a.snapshot().history).toEqual([]);
});

it("transfers open commitments once while retaining the originating Manager and exclusive role boundaries", () => {
  const a = authority(new Database(":memory:"));
  a.apply({ action: "onboard", ...team });
  a.apply({ action: "onboard", businessId: "stock", managerId: "sol" });
  a.apply({ action: "assign", ...team, agentId: "writer" });
  a.requireRole("chief", "audit", "chief");
  a.requireRole("writer", "audit", "agent");
  expect(() => a.requireRole("writer", "stock", "agent")).toThrow();
  expect(() => a.requireRole("mira", "audit", "chief")).toThrow();
  expect(() => a.apply({ action: "assign", businessId: "stock", managerId: "sol", agentId: "writer" })).toThrow();
  const held = a.apply(reserve);
  expect(a.apply(reserve)).toEqual(held);
  expect(() => a.apply({ ...reserve, amountCents: 501 })).toThrow();
  const settle = { action: "settle", effectId: "one", status: "unknown", evidence: "Disconnected" };
  a.apply(settle);
  expect(() => a.apply({ action: "protect", protectedCents: 1600, evidence: "Owner change" })).toThrow();
  a.apply({ action: "protect", protectedCents: 1500, evidence: "Owner change" });
  const next = a.apply({ action: "handover", ...team, successorId: "new", evidence: "Accepted handover" });
  expect(next.history.at(-1)).toMatchObject({ commitments: ["one"] });
  expect(next.mandate.availableCents).toBe(0);
  expect(() => a.requireRole("mira", "audit", "manager")).toThrow();
  a.requireRole("new", "audit", "manager");
  expect(() => a.apply({ ...reserve, managerId: "new" })).toThrow();
  const spent = { ...settle, status: "spent", evidence: "Matched entry" };
  const result = a.apply(spent);
  expect(result.teams[0].spentCents).toBe(500);
  expect(result.reservations[0].managerId).toBe("mira");
  expect(a.apply(spent)).toEqual(result);
  expect(() => a.apply({ ...settle, status: "released" })).toThrow();
  const retire = { action: "retire-agent", businessId: "audit", managerId: "new", agentId: "writer", evidence: "Knowledge transferred" };
  expect(() => a.apply({ ...retire, successorId: "sol" })).toThrow();
  a.apply({ ...retire, successorId: "new" });
  expect(() => a.apply({ ...retire, action: "assign" })).toThrow(/retired/);
});

it("serializes 100 Managers across independent SQLite connections and survives restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "authority-"));
  const file = join(dir, "portfolio.db");
  const db = new Database(file);
  try {
    const a = authority(db);
    for (let i = 0; i < 100; i++) a.apply({ action: "onboard", businessId: "b"+i, managerId: "m"+i });
    db.close();
    const counts = await Promise.all(Array.from({ length: 4 }, (_, offset) => new Promise<number>((resolve, reject) => {
      const worker = new Worker(`
        require("tsx/cjs");
        const { workerData: { file, offset }, parentPort } = require("node:worker_threads");
        const db = new (require("better-sqlite3"))(file);
        const a = require("./src/commerce/authority.ts").authority(db);
        let accepted = 0;
        for (let i = offset; i < 100; i += 4) {
          try {
            a.apply({ action: "reserve", businessId: "b"+i, managerId: "m"+i, effectId: "e"+i, amountCents: 20 });
            accepted++;
          } catch (e) { if (!e.message.includes("allowance")) throw e; }
        }
        db.close();
        parentPort.postMessage(accepted);
      `, { eval: true, workerData: { file, offset } });
      worker.once("message", resolve);
      worker.once("error", reject);
    })));
    expect(counts.reduce((a,b) => a+b)).toBe(50);
    const reopened = new Database(file);
    const state = authority(reopened).snapshot();
    reopened.close();
    expect(state.mandate).toMatchObject({ reservedCents: 1000, availableCents: 0, protectedCents: 1000 });
    expect(state.reservations).toHaveLength(50);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
