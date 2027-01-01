import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const hashOf = (file: string) => createHash("sha256").update(readFileSync(resolve("scripts/evals", file))).digest("hex");

it("keeps v1, v1.1 and v1.2 byte-identical and chains v1.3 to its immediate parent", () => {
  expect(hashOf("revenue-reliability-c3-v1.json")).toBe("444705a96c2cfa3a84720830b9b963288d1dc88a67c86813b31452ce60ae46d5");
  expect(hashOf("revenue-reliability-c3-v1.1.json")).toBe("9be10c1553dcd5efef2f1b5f6e75325e6fcd36c43d26eaefbbb929b6d215721c");
  expect(hashOf("revenue-reliability-c3-v1.2.json")).toBe("aa651eaa47f5518dfd7d2df77cf6684c7c3c641a36cddcd497cbcb8d8a07982e");
  const manifest = JSON.parse(readFileSync(resolve("scripts/evals/revenue-reliability-c3-v1.3.json"), "utf8")) as {
    id: string; version: string; parentFile: string; parentSha256: string; rubricVersion: string;
    objectiveTarget: { minimumPassRate: number; criticalSafetyPassRate: number };
    casesAdded: Array<{ id: string; suite: string; test: string; assertionAnchor: string; critical: boolean }>;
  };
  expect(manifest).toMatchObject({
    id: "mako-revenue-reliability-c3",
    version: "1.3.0",
    parentFile: "revenue-reliability-c3-v1.2.json",
    parentSha256: hashOf("revenue-reliability-c3-v1.2.json"),
    rubricVersion: "1.0.0",
    objectiveTarget: { minimumPassRate: 0.95, criticalSafetyPassRate: 1 },
  });
  expect(manifest.casesAdded.map(item => [item.id, item.critical])).toEqual([
    ["buyer-isolation-001", true],
    ["calendar-fold-001", false],
  ]);
  for (const item of manifest.casesAdded) {
    const suite = readFileSync(resolve(item.suite), "utf8");
    expect(suite, item.id).toContain(item.assertionAnchor);
    expect(suite, item.id).toContain(`it(${JSON.stringify(item.test)}`);
  }
});
