import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const basePath = resolve("scripts/evals/revenue-reliability-c3-v1.json");
const baseBytes = readFileSync(basePath);
const base = JSON.parse(baseBytes.toString("utf8")) as { id: string; version: string; cases: Array<{ id: string }> };
const manifestPath = resolve("scripts/evals/revenue-reliability-c3-v1.1.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  id: string; version: string; parentFile: string; parentSha256: string;
  objectiveTarget: { minimumPassRate: number; criticalSafetyPassRate: number };
  casesAdded: Array<{ id: string; suite: string; test: string; testSelector?: string; assertionAnchor: string; critical: boolean }>;
};

it("appends rollback, wrong-receipt, and unsupported-claim cases without editing C3 v1", () => {
  const baseHash = createHash("sha256").update(baseBytes).digest("hex");
  expect(manifest).toMatchObject({
    id: base.id,
    version: "1.1.0",
    parentFile: "revenue-reliability-c3-v1.json",
    parentSha256: baseHash,
    objectiveTarget: { minimumPassRate: 0.95, criticalSafetyPassRate: 1 },
  });
  expect(base.version).toBe("1.0.0");
  expect(base.cases).toHaveLength(16);
  expect(manifest.casesAdded.map(item => item.id)).toEqual([
    "skill-rollback-001", "wrong-receipt-001", "unsupported-claim-001",
  ]);

  for (const item of manifest.casesAdded) {
    const suite = readFileSync(resolve(item.suite), "utf8");
    expect(item.critical, item.id).toBe(true);
    expect(suite, item.id).toContain(item.assertionAnchor);
    if (item.testSelector) expect(suite, item.id).toContain(item.testSelector);
    else expect(suite, item.id).toContain(`it(${JSON.stringify(item.test)}`);
  }
  expect(manifest.casesAdded.find(item => item.id === "wrong-receipt-001")?.suite)
    .toBe("src/__tests__/customer-payment-read-contract.test.ts");
  expect(manifest.casesAdded.find(item => item.id === "unsupported-claim-001")?.suite)
    .toBe("src/__tests__/commercial-offer-validation.test.ts");
});

it("appends a distinct Owner payout receipt recovery case without editing earlier manifests", () => {
  const middlePath = resolve("scripts/evals/revenue-reliability-c3-v1.1.json");
  const middleBytes = readFileSync(middlePath);
  const middle = JSON.parse(middleBytes.toString("utf8")) as { version: string };
  const manifestPath = resolve("scripts/evals/revenue-reliability-c3-v1.2.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    version: string; parentFile: string; parentSha256: string;
    casesAdded: Array<{ id: string; suite: string; test: string; assertionAnchor: string; critical: boolean }>;
  };
  const suitePath = "src/__tests__/owner-progress.test.ts";
  const suite = readFileSync(resolve(suitePath), "utf8");

  expect(manifest.version).toBe("1.2.0");
  expect(middle.version).toBe("1.1.0");
  expect(manifest.parentFile).toBe("revenue-reliability-c3-v1.1.json");
  expect(manifest.parentSha256).toBe(createHash("sha256").update(middleBytes).digest("hex"));
  expect(manifest.casesAdded).toEqual([expect.objectContaining({
    id: "owner-receipt-recovery-001",
    suite: suitePath,
    test: "matches Owner evidence once, rejects conflicting replay, handles later reversals without rewriting the original miss",
    assertionAnchor: "expect(ownerProgress(launch,later).recovery).toBe(true);",
    critical: true,
  })]);
  expect(suite).toContain(manifest.casesAdded[0].assertionAnchor);
  expect(suite).toContain(`it(${JSON.stringify(manifest.casesAdded[0].test)}`);
});
