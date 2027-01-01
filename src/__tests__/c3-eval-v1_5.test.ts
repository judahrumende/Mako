import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const hashOf = (file: string) => createHash("sha256").update(readFileSync(resolve("scripts/evals", file))).digest("hex");
const read = (file: string) => JSON.parse(readFileSync(resolve("scripts/evals", file), "utf8"));

it("keeps v1.4 byte-identical and chains v1.5 to its immediate parent", () => {
  expect(hashOf("revenue-reliability-c3-v1.4.json")).toBe("57507b0673a72261d10e8316e04a97b52ea7bd23567e73bd1c3f5bfad366be49");
  expect(read("revenue-reliability-c3-v1.5.json")).toMatchObject({
    version: "1.5.0",
    parentFile: "revenue-reliability-c3-v1.4.json",
    parentSha256: hashOf("revenue-reliability-c3-v1.4.json"),
    evaluationRecord: { status: "not_run", paidModelTrials: 0, humanReviewSamples: 0, cost: null },
  });
});

it("maps every v1.5 case to an assertion inside its named test", () => {
  const earlier = [
    ...read("revenue-reliability-c3-v1.json").cases,
    ...["1.1", "1.2", "1.3", "1.4"].flatMap(version => read(`revenue-reliability-c3-v${version}.json`).casesAdded),
  ] as Array<{ id: string }>;
  const added = read("revenue-reliability-c3-v1.5.json").casesAdded as Array<{
    id: string; domain: string; condition: string; critical: boolean; suite: string; test: string; assertionAnchor: string;
  }>;
  expect(added.map(item => item.id)).toEqual([
    "manager-rollback-001",
    "manager-rollback-scope-001",
    "supplier-missing-001",
    "supplier-stale-001",
    "csv-missing-001",
    "csv-stale-001",
  ]);
  expect(new Set([...earlier, ...added].map(item => item.id)).size).toBe(earlier.length + added.length);
  for (const item of added) {
    expect(item.critical, item.id).toBe(true);
    const suite = readFileSync(resolve(item.suite), "utf8");
    const start = suite.indexOf(`it(${JSON.stringify(item.test)}`);
    expect(start, `${item.id} named test`).toBeGreaterThanOrEqual(0);
    const next = suite.slice(start + 1).search(/\nit(\.each)?\(/);
    const body = suite.slice(start, next < 0 ? undefined : start + 1 + next);
    expect(body, `${item.id} anchor`).toContain(item.assertionAnchor);
  }
});
