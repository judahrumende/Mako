import { expect, it } from "vitest";
import { compareOrderExports } from "../skills/supplier-export.js";

it("compares two bounded exports in integer AUD cents and omits unchanged items", () => {
  const result = compareOrderExports({
    before: "sku,unit_price\nA1,13.25\nB2,0.90\nC3,1.00\nOLD,4.00",
    after: "sku,unit_price\nA1,12.50\nB2,1.05\nC3,1.00\nNEW,2.00",
  }, "AUD");

  expect([...result.expected]).toEqual([
    ["A1", { beforeCents: 1325, afterCents: 1250 }],
    ["B2", { beforeCents: 90, afterCents: 105 }],
    ["OLD", { beforeCents: 400, afterCents: null }],
    ["NEW", { beforeCents: null, afterCents: 200 }],
  ]);
  expect(result.artifact).toBe(JSON.stringify([
    { sku: "A1", beforeCents: 1325, afterCents: 1250 },
    { sku: "B2", beforeCents: 90, afterCents: 105 },
    { sku: "OLD", beforeCents: 400, afterCents: null },
    { sku: "NEW", beforeCents: null, afterCents: 200 },
  ]));
  expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
});

it("rejects malformed, duplicate, unsupported-column and oversized exports before comparison", () => {
  const valid = "sku,unit_price\nA1,10.00";
  expect(() => compareOrderExports({ before: "sku,unit_price\nA1,10.001", after: valid }, "AUD")).toThrow(/invalid SKU or AUD unit price/);
  expect(() => compareOrderExports({ before: "sku,unit_price\nA1,10\nA1,11", after: valid }, "AUD")).toThrow(/duplicate SKU/);
  expect(() => compareOrderExports({ before: "sku,unit_price,notes\nA1,10,x", after: valid }, "AUD")).toThrow(/two-column CSV/);
  expect(() => compareOrderExports({ before: "sku,unit_price\nA1," + "1".repeat(262144), after: valid }, "AUD")).toThrow(/256 KB/);
  expect(() => compareOrderExports({ before: "sku,unit_price\n" + Array.from({ length: 1001 }, (_, i) => `SKU-${i},10`).join("\n"), after: valid }, "AUD")).toThrow(/1 to 1,000 item rows/);
});
