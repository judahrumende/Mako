import { expect, it } from "vitest";
import { classifyMappedAssertions } from "../../scripts/evals/c3-eval-classifier.mjs";

it("fails closed when Vitest exits nonzero after a mapped assertion passed", () => {
  expect(classifyMappedAssertions(["passed"], "evaluation_process_failed")).toEqual({
    status: "incomplete",
    failureCategory: "evaluation_process_failed",
  });
});

it("preserves assertion failures when the process also exits nonzero", () => {
  expect(classifyMappedAssertions(["failed"], "evaluation_process_failed")).toEqual({
    status: "failed",
    failureCategory: "behavioral_contract_failed",
  });
});

it("reports a Vitest timeout consistently when a mapped assertion emitted a pass", () => {
  expect(classifyMappedAssertions(["passed"], "evaluation_timeout")).toEqual({
    status: "incomplete",
    failureCategory: "evaluation_timeout",
  });
});
