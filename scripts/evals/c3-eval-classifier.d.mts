export function classifyMappedAssertions(
  statuses: string[],
  processFailure?: "evaluation_timeout" | "evaluation_process_failed" | null,
): { status: "passed" | "failed" | "incomplete"; failureCategory: string | null };
