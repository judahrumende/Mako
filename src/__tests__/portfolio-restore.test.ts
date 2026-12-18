import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { startPortfolio } from "../dashboard/portfolio-runtime.js";

it("restores a paused rehearsal from a live SQLite backup and recovers a missed week exactly once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "portfolio-restore-"));
  vi.stubEnv("ARCHIPELAGO_HOME", join(dir, "unused-fleet"));
  const source = join(dir, "practice.db");
  const copy = join(dir, "restored.db");
  const epoch = Date.UTC(2026, 0, 31, 12);
  const day = 86_400_000;
  let now = epoch;
  const launch = { id: "start", action: "launch", digest: "", confirmed: true };
  const hearing = { id: "allocation", action: "hearing" };
  const reserve = { id: "hold", action: "reserve", hearing: hearing.id, confirmed: true };
  const pause = { id: "stop", action: "pause" };
  const resume = { id: "continue", action: "resume" };
  const replay = [launch, hearing, reserve, pause];
  async function exercise<T>(path: string, run: (lab: Awaited<ReturnType<typeof startPortfolio>>) => Promise<T>) {
    const lab = await startPortfolio(path, () => now);
    try { return await run(lab); } finally { await lab.close(); }
  }
  try {
    const saved = await exercise(source, async lab => {
      const before = lab.snapshot();
      expect(before).toMatchObject({ practice: true, origin: null, authority: { version: 0, teams: [] } });
      expect(() => lab.command(launch)).toThrow();
      expect(lab.snapshot().finance.launch).toBeNull();
      launch.digest = before.preview!.digest!;
      lab.command(launch);
      lab.command(hearing);
      expect(() => lab.command({ ...reserve, confirmed: false })).toThrow();
      expect(lab.snapshot().authority.reservations).toEqual([]);
      lab.command(reserve);
      lab.command(pause);
      const state = lab.snapshot();
      expect(state.authority.reservations).toHaveLength(1);
      const hold = state.authority.reservations[0];
      expect(hold.amountCents).toBeGreaterThan(0);
      expect(state.authority.mandate).toMatchObject({ availableCents: 1000 - hold.amountCents,
        reservedCents: hold.amountCents, protectedCents: 1000, spentCents: 0 });
      expect(state.operations.paused).toBe(true);
      const reader = new Database(source, { readonly: true });
      try { await reader.backup(copy); } finally { reader.close(); }
      return state;
    });
    now += 8 * day;
    async function recover(file: string) {
      return exercise(file, async lab => {
        for (const command of replay) lab.command(command);
        expect(() => lab.command({ ...pause, action: "resume" })).toThrow();
        expect(() => lab.command({ ...hearing, id: "second" })).toThrow();
        expect(() => lab.command({ id: "change", action: "onboard", businessId: "other", managerId: "extra" })).toThrow();
        const paused = lab.snapshot();
        expect(paused.authority).toEqual(saved.authority);
        expect(paused.operations.reviews).toEqual(saved.operations.reviews);
        expect(paused.operations.recoveries).toEqual([expect.objectContaining({
          deadline: epoch + 7 * day, gapCents: 100_000, availableCents: saved.authority.mandate.availableCents,
        })]);
        expect(paused.finance).toMatchObject({ launch: epoch, receipts: [], clock: {
          status: "recovery", paidCents: 0, missed: [epoch + 7 * day], deadline: Date.UTC(2026, 1, 28, 12) } });
        lab.command(resume);
        lab.command(resume);
        lab.command({ ...reserve, id: "new-id-same-effect" });
        const { authority, finance, operations } = lab.snapshot();
        expect(authority).toEqual(saved.authority);
        expect(operations.paused).toBe(false);
        expect(operations.reviews.length).toBeGreaterThan(0);
        expect(operations.reviews.every(r => r.checkedAt === now && r.nextAt > now)).toBe(true);
        expect(operations.recoveries).toEqual(paused.operations.recoveries);
        expect(operations.cases).toEqual(saved.operations.cases);
        return { authority, finance, operations };
      });
    }
    const original = await recover(source);
    expect(await recover(copy)).toEqual(original);
    await exercise(copy, async lab => {
      for (const command of [...replay, resume]) lab.command(command);
      expect(lab.snapshot()).toMatchObject(original);
    });
    expect(readdirSync(dir)).not.toContain("unused-fleet");
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
