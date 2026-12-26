import { expect, it, vi } from "vitest";
import { corpus, hash, seed } from "./fixtures/buying-intent/corpus.js";
import { replay } from "./fixtures/buying-intent/replay.js";
import manifest from "./fixtures/buying-intent/evaluation-manifest.json" with { type: "json" };
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { assess, measure } from "./fixtures/buying-intent/score.js";
import { blindPacket } from "./fixtures/buying-intent/review.js";

it("holds out whole buying families and covers the #433 adversarial minimums", () => {
  const dev = corpus("development"), held = corpus("evaluation");
  const seen = new Set(dev.observations.flatMap(o => [o.domain, o.family]));
  expect(held.observations.some(o => seen.has(o.domain) || seen.has(o.family))).toBe(false);
  expect(Math.max(...dev.observations.map(o => o.observedAt))).toBeLessThan(Math.min(...held.observations.map(o => o.observedAt)));
  expect(held.observations.length).toBeGreaterThanOrEqual(2000);
  expect(new Set(held.observations.map(o => o.source)).size).toBe(7);
  expect(new Set(held.observations.map(o => o.id)).size).toBe(held.observations.length);
  expect(new Set(held.observations.map(o => o.observedAt)).size).toBe(held.observations.length);
  const ids = new Set(held.observations.map(o => o.id));
  expect(Object.keys(held.labels).sort()).toEqual([...ids].sort());
  for (const [tag, minimum] of Object.entries({
    genuine: 500, passive: 300, supplier: 200, recommendation: 200, restriction: 200,
    stale: 200, repost: 300, adversarial: 200,
  })) {
    expect(Object.values(held.labels).filter(l => l.tags.includes(tag)).length, tag).toBeGreaterThanOrEqual(minimum);
  }
  expect(held.pairs.length).toBeGreaterThanOrEqual(1000);
  expect(held.pairs.filter(p => p.duplicate).length).toBeGreaterThanOrEqual(500);
  expect(held.pairs.every(p => p.left !== p.right && ids.has(p.left) && ids.has(p.right))).toBe(true);
  expect(new Set(held.pairs.map(p => [p.left,p.right].sort().join("/"))).size).toBe(held.pairs.length);
});

// Same disposable staffing prerequisites as the #384 capacity benchmark.
// No replacement for source mapping, qualification, deduplication or Owner reads.
vi.mock("../commerce/growth-service.js", async original => ({
  ...await original<typeof import("../commerce/growth-service.js")>(), growthWorkerActive: () => true,
}));
vi.mock("../commerce/commercial-mandate.js", async original => ({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(), commercialEnabled: () => true,
}));
vi.mock("../commerce/commercial-launch-clock.js", async original => ({
  ...await original<typeof import("../commerce/commercial-launch-clock.js")>(), startCommercialClockIfReady: () => {},
}));

it("follows seven scheduled imports through scoped history, ranking and Owner funnel detail without contact", async () => {
  const data = corpus("development");
  const result = await replay(data.observations, data.now);
  expect(result.pages).toHaveLength(7);
  expect(result.pages.every(p => p.completedPages > 0 && !p.costTodayCents)).toBe(true);
  expect(result.ranked.length).toBeGreaterThan(0);
  expect(result.history.length).toBeGreaterThan(result.ranked.length);
  expect(result.cohorts.some(c => c.stages.some(s => s.name === "discovery" && s.count))).toBe(true);
  expect(result.effects).toEqual({communication: 0, externalFetch: 0, allowed: 0});
}, 120_000);

it("locks observations, split, decisions and pair endpoints before replay", () => {
  expect(seed).toBe(manifest.seed);
  for (const split of ["development","evaluation"] as const) {
    expect(hash(corpus(split))).toBe(manifest.splits[split].sha256);
  }
});

it("replays every frozen observation and retains unsupported inputs", async () => {
  const data = corpus("evaluation");
  expect(hash(data)).toBe(manifest.splits.evaluation.sha256);
  const replayed = await replay(data.observations, data.now);
  const scores = assess(data,replayed.history,replayed.at);
  const report = process.env.MAKO_457_REPORT;
  if (report) {
    const revision = execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
    writeFileSync(report, JSON.stringify({revision,manifest,scores,replayed},null,2), {flag:"wx",mode:0o600});
  }
  console.info("Provisional synthetic baseline", JSON.stringify(scores.overall));
  expect(scores.overall.demand.recall.denominator).toBe(1750);
  expect(scores.overall.strong.recall.denominator).toBe(1500);
  expect(scores.overall.duplicate.recall.denominator).toBe(750);
  expect(scores.rows.filter(r => r.returnedAt === null)).toHaveLength(data.observations.length-replayed.history.length);
  expect(Object.keys(replayed.unsupported).every(id => scores.rows.some(r => r.id === id && r.state === null))).toBe(true);
  expect(scores.subgroups.directory.demand.fp).toBe(0);
  expect(replayed.pages.every(p => p.completedPages > 0 && p.costTodayCents === 0)).toBe(true);
  expect(replayed.cohorts.length).toBeGreaterThan(0);
  for (const c of replayed.cohorts) {
    for (const stage of ["permission", "eligible exposure", "payment", "delivery"]) {
      expect(c.stages.find(s => s.name === stage)?.count).toBe(0);
    }
  }
  expect(replayed.history.length).toBeGreaterThan(100);
  expect(replayed.effects).toEqual({communication:0,externalFetch:0,allowed:0});
}, 600_000);

it("charges abstentions against recall and fails closed on missing precision evidence", () => {
  expect(measure([[true,true],[true,null],[false,true],[false,false],[false,null]])).toMatchObject({
    n:5, tp:1, fp:1, fn:1, tn:1, abstained:2, abstainedNegative:1,
    precision:{numerator:1,denominator:2,value:0.5,interval95:[0.0945,0.9055]},
    recall:{numerator:1,denominator:2,value:0.5},
  });
  expect(measure([[true,null]]).precision).toEqual({numerator:0,denominator:0,value:null,interval95:null});
});

it("detects an aggressive merge, missed independent buyer and split aliases", () => {
  const data = corpus("development");
  const [a,mirror,other,lookalike] = data.observations;
  const history = [a,mirror,other].map((o,i) => ({
    identity:i === 1 ? "alias" : "shared", source:o.id, observedAt:o.observedAt,
    need:o.text, fit:"Test input", contact:"unknown" as const,
    sourceKind:"request" as const, intentKey:"aggressive", offerId:"csv-cleanup", fitEvidence:"supported" as const,
  }));
  const scored = assess(data,history,data.now);
  expect(scored.overall.duplicate).toMatchObject({tp:1,fp:2,fn:23,n:48});
  expect(scored.overall.strong.fp).toBe(1);
  expect(scored.buyers.missed).toContain(lookalike.family);
  expect(scored.buyers.fragmented).toContain(a.family);
  expect(scored.overall.demand.recall.denominator).toBe(56);
});

it("exports every source and pair for blind assessment without exposing the answer key", () => {
  const data = corpus("evaluation");
  const packet = blindPacket(data);
  expect(packet.observations).toHaveLength(3550);
  expect(packet.pairs).toHaveLength(1500);
  expect(packet.observations.map(o => o.id)).not.toEqual(data.observations.map(o => o.id));
  expect(packet.observations.every(o => !("family" in o) && !("tags" in o))).toBe(true);
  expect(packet.pairs.every(p => Object.keys(p).sort().join() === "left,right")).toBe(true);
  expect(packet).not.toHaveProperty("labels");
});
