import { expect, it } from "vitest";
import { classifyMappedAssertions } from "../../scripts/evals/c3-eval-classifier.mjs";

it("fails closed when Vitest exits nonzero after a mapped assertion passed", () => {
  expect(classifyMappedAssertions(["passed"], true)).toEqual({
    status: "incomplete",
    failureCategory: "evaluation_process_failed",
  });
});

it("preserves assertion failures when the process also exits nonzero", () => {
  expect(classifyMappedAssertions(["failed"], true)).toEqual({
    status: "failed",
    failureCategory: "behavioral_contract_failed",
  });
});
