import { describe, expect, it } from "vitest";
import {
  INTERNAL_TOOL_TASK_REGISTRY,
  SUPPLIER_CATALOG_COMPARISON_TASK_CONTRACT,
  SUPPLIER_CATALOG_PRICE_RANKING_TASK_CONTRACT,
  createInternalToolTaskRegistry,
  internalToolTaskContractDigest,
  resolveOwnerTaskChoice,
  type InternalToolTaskContract,
} from "../commerce/internal-tool-task-contracts.js";

const comparison = SUPPLIER_CATALOG_COMPARISON_TASK_CONTRACT;
const ranking = SUPPLIER_CATALOG_PRICE_RANKING_TASK_CONTRACT;

describe("internal Tool task contracts", () => {
  it("resolves only the exact owner-registered task, version and schemas", () => {
    const tasks = INTERNAL_TOOL_TASK_REGISTRY;
    expect(resolveOwnerTaskChoice(tasks, comparison)).toMatchObject({
      kind: "registered", toolSupport: "supported", contract: comparison,
    });
    expect(resolveOwnerTaskChoice(tasks, ranking)).toMatchObject({
      kind: "registered", toolSupport: "unsupported", contract: ranking,
    });
  });

  it("holds unknown task kinds, versions and schema revisions", () => {
    const tasks = INTERNAL_TOOL_TASK_REGISTRY;
    expect(resolveOwnerTaskChoice(tasks, { ...comparison, taskKind: "customer-export" }))
      .toEqual({ kind: "held", reason: "unregistered-task" });
    expect(resolveOwnerTaskChoice(tasks, { ...comparison, version: comparison.version + 1 }))
      .toEqual({ kind: "held", reason: "unregistered-task" });
    expect(resolveOwnerTaskChoice(tasks, { ...comparison, inputSchemaDigest: "e".repeat(64) }))
      .toEqual({ kind: "held", reason: "schema-mismatch" });
    expect(resolveOwnerTaskChoice(tasks, { ...comparison, outputSchemaDigest: "f".repeat(64) }))
      .toEqual({ kind: "held", reason: "schema-mismatch" });
  });

  it("holds malformed registries without throwing", () => {
    const malformed = { "supplier-catalog-comparison@2": { contract: null, toolSupport: "supported" } };
    expect(resolveOwnerTaskChoice(malformed as never, comparison))
      .toEqual({ kind: "held", reason: "invalid-registry" });
  });

  it("rejects effects, nondeterminism, extra contract fields and duplicate registrations", () => {
    expect(() => createInternalToolTaskRegistry([{
      contract: { ...comparison, effectClass: "payment" as never }, toolSupport: "supported",
    }])).toThrow();
    expect(() => createInternalToolTaskRegistry([{
      contract: { ...comparison, deterministic: false as never }, toolSupport: "supported",
    }])).toThrow();
    expect(() => createInternalToolTaskRegistry([{
      contract: { ...comparison, customerId: "customer-a" } as InternalToolTaskContract,
      toolSupport: "supported",
    }])).toThrow();
    expect(() => createInternalToolTaskRegistry([
      { contract: comparison, toolSupport: "supported" },
      { contract: comparison, toolSupport: "unsupported" },
    ])).toThrow(/duplicate/i);
  });

  it("keeps a canonical digest tied to contract and schema version without Business data", () => {
    expect(internalToolTaskContractDigest(comparison)).toMatch(/^[a-f0-9]{64}$/);
    expect(internalToolTaskContractDigest(comparison)).not.toBe(internalToolTaskContractDigest(ranking));
    const resolved = resolveOwnerTaskChoice(INTERNAL_TOOL_TASK_REGISTRY, comparison);
    expect(JSON.stringify(resolved)).not.toMatch(/customer|businessId|prompt|conversation/i);
  });
});
