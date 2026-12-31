import { describe, expect, it } from "vitest";
import { minimiseToolEvidence } from "../conversations/command-evidence.js";

const delegationId = "16281706-5355-5777-ab34-df6999dd9f85";

describe("minimiseToolEvidence", () => {
  it("preserves only database-validated stable delegation IDs in their typed tool fields", () => {
    const raw = JSON.stringify({ id: delegationId, workerId: "worker-alpha", state: "queued" });
    expect(minimiseToolEvidence(raw, "delegate_work", new Set([delegationId]))).toBe(raw);
    expect(minimiseToolEvidence(raw, "unrelated_tool")).not.toContain(delegationId);
    expect(minimiseToolEvidence(raw)).not.toContain(delegationId);
    expect(minimiseToolEvidence(raw, "delegate_work")).not.toContain(delegationId);
  });

  it("preserves the parent ID only on a typed revision result", () => {
    const raw = JSON.stringify({ id: delegationId, parentId: delegationId, workerId: "worker-alpha", state: "queued" });
    expect(minimiseToolEvidence(raw, "revise_delegated_work", new Set([delegationId]))).toBe(raw);
    expect(JSON.parse(minimiseToolEvidence(raw, "delegate_work"))).toEqual({
      id: "[bank details]ab34-df6999dd9f85", parentId: "[bank details]ab34-df6999dd9f85", workerId: "worker-alpha", state: "queued",
    });
  });

  it("keeps redacting malformed references and financial evidence", () => {
    const adversarial = "16281706-5355-5777-ab34-df6999dd9f8f";
    const malformed = JSON.stringify({ id: adversarial, workerId: "worker-alpha", state: "queued" });
    expect(minimiseToolEvidence(malformed, "delegate_work")).not.toContain(adversarial);
    const financial = JSON.stringify({ note: "account number: 123456789012345678; BSB 123-456", accountNumber: "123456789012345678" });
    const safe = minimiseToolEvidence(financial, "delegate_work");
    expect(safe).not.toContain("123456789012345678");
    expect(safe).not.toContain("123-456");
    expect(safe).toContain("[bank details]");
    expect(safe).toContain("\"accountNumber\":\"[private]\"");
  });
});
