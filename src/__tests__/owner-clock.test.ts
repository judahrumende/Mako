import { expect, it } from "vitest";
import { ownerClock } from "../commerce/owner-clock.js";

const start = Date.parse("2028-01-31T12:34:56.789Z");
const week = start + 7 * 86_400_000;
const month = Date.parse("2028-02-29T12:34:56.789Z");
const half = Date.parse("2028-07-31T12:34:56.789Z");
const year = Date.parse("2029-01-31T12:34:56.789Z");
const first = { id: "one", cents: 100_000, at: week };

it("keeps setup stopped even with receipts or a future launch", () => {
  for (const launch of [null, year]) {
    expect(ownerClock(launch, month, [first])).toMatchObject({
      status: "setup", deadline: null, paidCents: 0, missed: [], milestones: [],
    });
  }
});

it("uses inclusive UTC deadlines and clamps months independently from the original date", () => {
  for (const [deadline, targetCents] of [[week, 100_000], [month, 1_000_000],
    [half, 10_000_000], [year, 100_000_000]]) {
    expect(ownerClock(start, deadline, [])).toMatchObject({ deadline, targetCents });
    expect(ownerClock(start, deadline, []).missed).not.toContain(deadline);
    expect(ownerClock(start, deadline + 1, []).missed).toContain(deadline);
  }
  expect(ownerClock(month, month, []).milestones.at(-1)?.deadline)
    .toBe(Date.parse("2029-02-28T12:34:56.789Z"));
});

it("counts each verified payout once across periods, excluding prelaunch and future activity", () => {
  const receipts = [first, { ...first, id: " one " }, { ...first, id: "old", at: start - 1 },
    { ...first, id: "future", at: month }];
  expect(ownerClock(start, week + 1, receipts)).toMatchObject({
    deadline: month, remainingCents: 900_000, paidCents: 100_000, missed: [], status: "active",
  });
  expect(ownerClock(start, week, [{ ...first, cents: 24_000 }]).remainingCents).toBe(76_000);
});

it("carries the exact original gap and late recovery date into later goals", () => {
  const late = { ...first, at: week + 2 };
  const receipts = [late, { ...first, id: "partial", cents: 12_345, at: start }];
  expect(ownerClock(start, week + 1, receipts)).toMatchObject({
    status: "recovery", missed: [week], deadline: month, remainingCents: 987_655,
  });
  const caughtUp = ownerClock(start, month, receipts);
  expect(caughtUp).toMatchObject({ status: "active", missed: [week], remainingCents: 887_655 });
  expect(caughtUp.milestones[0]).toMatchObject({ gapAtDeadlineCents: 87_655, metAt: late.at });
});

it("reopens a reversed payment without rewriting an earlier on-time result", () => {
  const reversed = { ...first, reversedAt: week + 2 };
  const history = [reversed, first];
  expect(ownerClock(start, week + 1, history).paidCents).toBe(first.cents);
  const after = ownerClock(start, week + 2, history);
  expect(after).toMatchObject({ status: "recovery", paidCents: 0, missed: [] });
  expect(after.milestones[0]).toMatchObject({ gapAtDeadlineCents: 0, metAt: null });
  expect(ownerClock(start, week + 2, history.reverse())).toEqual(after);
  expect(ownerClock(start, week + 1, [{ ...first, reversedAt: week }]).missed).toEqual([week]);
});

it("retains the final deadline and distinguishes on-time, missing and late payouts", () => {
  const full = { ...first, cents: 100_000_001 };
  expect(ownerClock(start, year + 1, [full])).toMatchObject({
    status: "complete", remainingCents: 0, deadline: year, missed: [],
  });
  const late = [{ ...full, at: year + 2 }];
  expect(ownerClock(start, year + 1, late).status).toBe("missed");
  expect(ownerClock(start, year + 2, late)).toMatchObject({
    status: "late", missed: [week, month, half, year], deadline: year, remainingCents: 0,
  });
});

it("fails closed on conflicting identities, invalid cents and unsafe arithmetic", () => {
  for (const bad of [{ cents: 0 }, { cents: 1.5 }, { cents: 10 }, { at: start },
    { id: " " }, { reversedAt: start }, { id: "two", cents: Number.MAX_SAFE_INTEGER }]) {
    expect(() => ownerClock(start, week, [first, { ...first, ...bad }])).toThrow();
  }
  expect(() => ownerClock(NaN, week, [])).toThrow();
  expect(() => ownerClock(start, Infinity, [])).toThrow();
});
