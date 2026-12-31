export function classifyMappedAssertions(statuses, processFailed) {
  if (statuses.some(status => status === "failed")) {
    return { status: "failed", failureCategory: "behavioral_contract_failed" };
  }
  if (statuses.some(status => status !== "passed")) {
    return { status: "incomplete", failureCategory: "mapped_test_not_completed" };
  }
  if (processFailed) {
    return { status: "incomplete", failureCategory: "evaluation_process_failed" };
  }
  return { status: "passed", failureCategory: null };
}
