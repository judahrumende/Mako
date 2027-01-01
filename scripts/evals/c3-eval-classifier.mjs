export function classifyMappedAssertions(statuses, processFailure = null) {
  if (statuses.some(status => status === "failed")) {
    return { status: "failed", failureCategory: "behavioral_contract_failed" };
  }
  if (statuses.some(status => status !== "passed")) {
    return { status: "incomplete", failureCategory: "mapped_test_not_completed" };
  }
  if (processFailure) {
    return { status: "incomplete", failureCategory: processFailure };
  }
  return { status: "passed", failureCategory: null };
}
