import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reconcileVentures } from "../commerce/ventures.js";
import { operationStore } from "../commerce/commercial-store.js";
import { portfolioCommand, readPortfolio } from "../conversations/command-portfolio.js";

const start = Date.parse("2026-12-01T00:00:00+08:00");
const day = 86_400_000;
const now = start + 7 * day;
const question = { text: "Which Businesses qualify?", scope: { kind: "portfolio" } } as const;
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "chief-portfolio-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "0");
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "1");
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Unexpected network request"); }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

function files() {
  return readdirSync(home).map(name => [name, readFileSync(join(home, name))]);
}

// Saved commercial projections from portfolio-provisioning and business-performance.
// These writers are not installed on every workspace. Never run a review to answer.
function portfolio(count = 1) {
  operationStore(true, db => db.transaction(() => {
    db.exec(`CREATE TABLE portfolio_admissions(
      businessId TEXT PRIMARY KEY,managerId TEXT UNIQUE,trial INTEGER UNIQUE,copyId TEXT UNIQUE,
      template TEXT,version TEXT,scope TEXT UNIQUE,openedAt INTEGER,closedAt INTEGER,
      purpose TEXT,place INTEGER UNIQUE,predecessor TEXT UNIQUE,enabled INTEGER);
      CREATE TABLE IF NOT EXISTS business_performance(businessId TEXT,day TEXT,revision INTEGER,
        reviewedAt INTEGER,body TEXT,PRIMARY KEY(businessId,day,revision));`);
    const insert = db.prepare("INSERT INTO portfolio_admissions VALUES(?,?,?,?,'audit','v1',?,?,NULL,'initial',?,NULL,1)");
    for (let i = 1; i <= count; i++) insert.run("b" + i, "m" + i, i, "copy" + i, "private" + i, start, i);
  })());
}

function review(businessId: string, cents: (number | null)[], revision = 1) {
  operationStore(true, db => db.transaction(() => {
    const save = db.prepare("INSERT INTO business_performance VALUES(?,?,?,?,?)");
    cents.forEach((netCents, i) => {
      const date = "2026-12-" + String(i + 1).padStart(2, "0");
      save.run(businessId, date, revision, start + day * (i + 1), JSON.stringify({
        businessId, openedAt: start, day: date, netCents, coverage: netCents === null ? "unresolved" : "complete",
        availability: [], gaps: netCents === null ? [{ id: "cost", reason: "private vendor" }] : [],
        events: [{ id: "private order" }],
      }));
    });
  })());
}

it("answers the Owner from seven reconciled Perth days offline without changing the workspace", () => {
  portfolio();
  review("b1", [0, 0, 0, 0, 0, 0, 70_000]);
  const before = files();
  const answer = portfolioCommand(question, now)!;
  expect(answer).toMatchObject({
    version: 1, state: "completed", currency: "AUD", jobId: null, approvalId: null,
    coverage: { assessed: 1, missing: 0, total: 1 },
    rows: [{ businessId: "b1", status: "qualified", weeklyNetCents: 70_000 }],
  });
  expect(answer.output).toContain("1 of 1");
  expect(JSON.stringify(answer)).not.toContain("private");
  expect(files()).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps one deadline through repeated lows, with a new period only after recovery", () => {
  portfolio();
  review("b1", [...Array(6).fill(10_000), 9_999, ...Array(8).fill(10_000), 0]);
  const ask = (days: number) => portfolioCommand(question, start + days * day)!.rows[0];
  const recovery = { failedOn: "2026-12-07", dueOn: "2026-12-14" };
  expect(ask(7)).toMatchObject({ status: "improving", weeklyNetCents: 69_999, recovery });
  expect(ask(13)).toMatchObject({ status: "improving", recovery });
  expect(ask(14)).toMatchObject({ status: "qualified", recovery: null });
  expect(ask(16)).toMatchObject({ status: "improving", recovery: { failedOn: "2026-12-16", dueOn: "2026-12-23" } });
  review("b1", Array(16).fill(0), 2);
  const before = files();
  expect(ask(16)).toMatchObject({ status: "review_due", recovery, weeklyNetCents: 0 });
  expect(files()).toEqual(before);
});

it("skips only independently verified whole Perth outages, excluding partial opening and current days", () => {
  portfolio(4);
  for (const id of ["b1", "b2", "b3", "b4"]) review(id, [70_000, 0, 0, 0, 0, 0, 0, 0]);
  operationStore(true, db => {
    const set = db.prepare(`UPDATE business_performance SET body=json_set(body,'$.availability',json(?),'$.coverage',?)
      WHERE day='2026-12-02' AND businessId=?`);
    for (const id of ["b1", "b2", "b3"]) {
      set.run(JSON.stringify([{ id: "monitor", start: start + day, end: start + day * 2 - Number(id === "b2"),
        kind: "technical", independent: id !== "b3" }]), id === "b1" ? "outage" : "complete", id);
    }
    db.prepare("UPDATE portfolio_admissions SET openedAt=? WHERE businessId='b4'").run(start + 1);
    db.prepare("UPDATE business_performance SET body=json_set(body,'$.openedAt',?) WHERE businessId='b4'").run(start + 1);
  });
  const ask = (at: number) => portfolioCommand(question, at)!.rows;
  expect(ask(now + day - 1)[0]).toMatchObject({ status: "observing", weeklyNetCents: null });
  expect(ask(now + day).map(r => r.weeklyNetCents)).toEqual([70_000, 0, 0, 0]);
  expect(ask(now + day)[0].window).not.toContain("2026-12-02");
});

it("counts 97 of 100 before paging and asks for refresh if an off-page record changes", () => {
  portfolio(100);
  review("b1", Array(7).fill(10_000));
  operationStore(true, db => db.transaction(() => {
    const copy = db.prepare(`INSERT INTO business_performance
      SELECT ?,day,revision,reviewedAt,json_set(body,'$.businessId',?) FROM business_performance WHERE businessId='b1'`);
    for (let i = 2; i <= 100; i++) copy.run("b" + i, "b" + i);
    db.exec(`UPDATE business_performance SET body=json_set(body,'$.netCents',NULL,'$.coverage','unresolved')
      WHERE businessId='b97' AND day='2026-12-03';
      UPDATE business_performance SET body='{' WHERE businessId='b98' AND day='2026-12-03';
      DELETE FROM business_performance WHERE businessId='b99' AND day='2026-12-03'`);
  })());
  const first = portfolioCommand(question, now)!;
  expect(first.output).toContain("97 of 100");
  expect(first.summary).toMatchObject({ qualified: 97, weeklyNetCents: null, assessedNetCents: 6_790_000 });
  expect(first.coverage).toEqual({ assessed: 97, missing: 3, total: 100 });
  const ids = new Set<string>();
  let page = first;
  for (;;) {
    expect(page.rows).toHaveLength(25);
    expect(page.sources.length).toBeLessThanOrEqual(20);
    expect(page.coverage).toEqual(first.coverage);
    for (const row of page.rows) ids.add(row.businessId);
    if (!page.nextPage) break;
    page = readPortfolio(question.scope, now + 1, page.nextPage);
  }
  expect(ids.size).toBe(100);
  expect(page.rows.filter(r => r.status === "unresolved")).toHaveLength(3);
  review("b97", Array(7).fill(0), 2);
  expect(() => readPortfolio(question.scope, now + 2, first.nextPage!)).toThrow(/refresh/i);
  expect(portfolioCommand(question, now)!.coverage.assessed).toBe(98);
  expect(first.coverage.assessed).toBe(97);
});

it("distinguishes a missing roster, a legacy venture, an absent review and a genuine zero", () => {
  const ask = () => portfolioCommand({ ...question, text: "How are my businesses doing?" }, now)!;
  expect(ask()).toMatchObject({ summary: { launched: null, qualified: null }, sources: [{ availability: "unavailable" }] });
  expect(readdirSync(home)).toEqual([]);
  reconcileVentures([{ key: "method-1", name: "Test", brief: "private", startedAt: start,
    exposure: 10, netCents: 100_000, pending: false, completed: false, priority: 1, evidence: "private" }], now);
  const before = files();
  expect(ask()).toMatchObject({ summary: { launched: null, templateCapacity: 100 },
    rows: [{ status: "unresolved", weeklyNetCents: null, reason: expect.stringMatching(/costs/i) }] });
  expect(files()).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
});

it("isolates the requested Business before aggregation and rejects unavailable scope without widening", () => {
  portfolio(2);
  review("b1", Array(7).fill(0));
  review("b2", Array(7).fill(99_999));
  const ask = (businessId: string) => portfolioCommand({ ...question, scope: { kind: "business", businessId } }, now)!;
  const result = ask("b1");
  expect(result).toMatchObject({ summary: { weeklyNetCents: 0, qualified: 0 },
    coverage: { assessed: 1, missing: 0, total: 1 }, rows: [{ businessId: "b1" }] });
  expect(result.summary).not.toHaveProperty("templateCapacity");
  expect(JSON.stringify(result)).not.toContain('"b2"');
  expect(ask("absent")).toMatchObject({ rows: [], sources: [{ availability: "unavailable" }] });
  expect(portfolioCommand({ ...question, scope: { kind: "record" } as never }, now)).toBeUndefined();
  expect(portfolioCommand({ ...question, text: "Which Businesses qualify? Close the rest." }, now)).toBeUndefined();
});

it("separates Perth opportunity trials from replacements, closed history and verified operations", () => {
  portfolio(3);
  review("b1", Array(7).fill(10_000));
  review("b2", Array(7).fill(10_000));
  operationStore(true, db => {
    db.exec("CREATE TABLE IF NOT EXISTS business_performance_closures(businessId TEXT PRIMARY KEY, day TEXT, recordedAt INTEGER)");
    db.prepare("INSERT INTO business_performance_closures VALUES('b1','2026-12-07',?)").run(now);
    db.prepare("UPDATE portfolio_admissions SET purpose='replacement',predecessor='b1',openedAt=? WHERE businessId='b3'").run(now);
    db.exec("UPDATE portfolio_admissions SET enabled=0 WHERE businessId='b2'");
  });
  withSales(db => {
    demandStore(db);
    const insert = db.prepare(`INSERT INTO demand_experiments
      (id,hypothesis,market,channel,startedAt,timeLimitMinutes,automatic,opportunityKey)
      VALUES (?,'private','private','inbound',?,60,1,?)`);
    for (const [id, at] of [[3, now], [4, now - 1], [5, now], [6, now + 1]]) insert.run(id, at, "private-" + id);
  });
  const before = files();
  const answer = portfolioCommand({ ...question, text: "Which Businesses are operating?" }, now)!;
  expect(answer.summary).toMatchObject({ templateCapacity: 100, launched: 3, closed: 1, operating: null,
    daily: expect.arrayContaining([
      { date: "2026-12-07", opportunities: 1, replacements: 0, additions: 0 },
      { date: "2026-12-08", opportunities: 1, replacements: 1, additions: 0 },
    ]) });
  expect(answer.rows[0]).toMatchObject({ status: "closed", operating: false, reason: expect.stringMatching(/obligations/) });
  expect(answer.rows[1]).toMatchObject({ status: "qualified", operating: false });
  expect(answer.rows[2]).toMatchObject({ status: "observing", operating: null });
  expect(answer.coverage).toEqual({ assessed: 1, missing: 1, total: 2 });
  expect(answer.output).toMatch(/operating.*unavailable/i);
  expect(JSON.stringify(answer)).not.toContain("private");
  expect(files()).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
});

it("never takes over deliberate model, file or mixed requests, or reads while disabled", () => {
  for (const request of [{ ...question, modelSelection: { model: "deliberate" } },
    { ...question, attachments: ["scoped file"] }, { ...question, workMode: "files" }]) {
    expect(portfolioCommand(request, now)).toBeUndefined();
  }
  vi.stubEnv("ARCHIPELAGO_COMMAND_CENTRE_PORTFOLIO", "0");
  expect(portfolioCommand(question, now)).toBeUndefined();
  expect(readdirSync(home)).toEqual([]);
});

it("keeps a known decline deadline when costs go missing, and distinguishes incomplete sources", () => {
  portfolio(2);
  review("b1", [...Array(7).fill(0), null]);
  review("b2", Array(8).fill(10_000));
  const answer = portfolioCommand(question, now + day)!;
  expect(answer.rows[0]).toMatchObject({ status: "unresolved", weeklyNetCents: null,
    recovery: { failedOn: "2026-12-07", dueOn: "2026-12-14" } });
  expect(answer.rows[1]).toMatchObject({ status: "qualified", weeklyNetCents: 70_000 });
  expect(answer.sources).toContainEqual(expect.objectContaining({ id: "discovery", availability: "unavailable",
    observedAt: null, revision: null }));
  expect(answer.summary).toMatchObject({ qualified: 1, weeklyNetCents: null });
  expect(answer.output).toMatch(/1 of 2/);
});
