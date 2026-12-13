const metrics = ["stock count", "exceptions", "orders", "deliveries", "qualified leads", "replies", "failed checks", "completed checks"];

export const reportingInstruction = `For a confirmed, non-private operational count, include one line for the Principal: ` +
  `Finding: <metric> = <count>. Use one of ${metrics.join(", ")} and an integer 0 to 99999 without punctuation. ` +
  `Use Correction: instead of Finding: only to explicitly correct the preceding result for the same metric. ` +
  `Omit this line for confidential data, estimates, identifiers or unverified work.`;

export function finding(output: string | null) {
  if (!output) return;
  const matches = [...output.matchAll(/^(Finding|Correction): ([a-z ]+) = (0|[1-9]\d{0,4})$/gm)]
    .filter(match => metrics.includes(match[2]));
  if (matches.length !== 1) return;
  const [, kind, metric, value] = matches[0];
  return { kind, metric, value: Number(value) };
}
