export function classifyMappedAssertions(
  statuses: string[],
  processFailed: boolean,
): { status: "passed" | "failed" | "incomplete"; failureCategory: string | null };
