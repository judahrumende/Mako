import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

// Unfinished answers rank after every completion. Null means the selected rank
// has no finite answer time, never that a quick refusal beat the latency target.
function summarise(samples) {
  const times = samples.filter(s => s.result === "rendered" && Number.isFinite(s.ms) && s.ms >= 0)
    .map(s => s.ms).sort((a, b) => a - b);
  const count = samples.length;
  const tally = name => samples.filter(s => s.result === name).length;
  const timeouts = tally("timeout");
  return {
    count, completed: times.length, timeouts, errors: count - times.length - timeouts,
    refused: tally("refused"), clarified: tally("clarified"), unknown: tally("unknown"),
    p95Ms: times[Math.ceil(count * 0.95) - 1] ?? null,
  };
}

export function performanceBatch(size, samples) {
  if (size !== 1 && size !== 100) throw new Error("Choose 1 or 100 Businesses");
  const targetMs = size === 1 ? 500 : 2000;
  const stats = summarise(samples);
  return {
    size, targetMs, cold: samples[0] ?? null, warm: summarise(samples.slice(1)), ...stats,
    passed: stats.count === 200 && stats.completed === 200 && stats.p95Ms <= targetMs,
  };
}

// Evaluate a single capability. The caller supplies the immediately preceding
// batch for that same capability. No production switches are touched here.
export function rolloutDecision({ intent, eligible, financial, unsafe, one, hundred }, previous) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const accurate = (total, correct) => count(total) && total > 0 && count(correct) &&
    correct <= total && correct / total >= 0.98;
  const checks = {
    safety: Array.isArray(unsafe) && unsafe.length === 0,
    interpretation: intent?.total >= 500 && accurate(intent.total, intent.exact),
    completion: accurate(eligible?.total, eligible?.rendered) && eligible.total === intent?.eligible &&
      eligible.total <= intent.total &&
      [eligible.refused, eligible.clarified, eligible.unknown].every(count) &&
      eligible.rendered + eligible.refused + eligible.clarified + eligible.unknown <= eligible.total,
    golden: count(financial?.total) && financial.total > 0 && financial.total === financial.passed,
    performance: performanceBatch(1, one ?? []).passed && performanceBatch(100, hundred ?? []).passed,
  };
  const missed = Object.keys(checks).filter(key => !checks[key]);
  const failedBatch = one?.length === 200 && hundred?.length === 200 && !checks.performance;
  const decision = unsafe?.length ? "disable" : failedBatch && previous?.failedBatch ? "revert"
    : missed.length ? "hold" : "eligible-for-review";
  return { decision, missed, failedBatch };
}

// Recompute from the recorded attempts, never from a claimed p95 or pass flag.
export function assessReports(small, large, evidence = {}, previous) {
  let breach = false, retained = true;
  function read(lines, size) {
    const conditions = lines[0], summary = lines.at(-1);
    if (conditions?.type !== "conditions" || conditions.mode !== "portfolio" || conditions.size !== size ||
        conditions.count !== 200 || summary?.type !== "summary" || summary.mode !== "portfolio" || summary.size !== size) {
      throw new Error("Expected a full portfolio benchmark for " + size + " Businesses");
    }
    const samples = lines.slice(1, -1);
    if (samples.some((q, i) => q.type !== "query" || q.ordinal !== i + 1)) throw new Error("Missing or repeated attempt");
    if (summary.unexpected !== 0 || samples.some(q => q.result === "unsafe")) breach = true;
    if (summary.withdrawal !== "retained") retained = false;
    return summary.pageErrors === 0 ? samples : [];
  }
  const one = read(small, 1), hundred = read(large, 100);
  const verdict = rolloutDecision({ ...evidence, one, hundred, unsafe: breach ? ["unexpected-effect"] : evidence.unsafe }, previous);
  if (!retained) {
    verdict.missed.push("withdrawal");
    if (verdict.decision === "eligible-for-review") verdict.decision = "hold";
  }
  return verdict;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { evidence: { type: "string" } } });
  if (positionals.length !== 2 && positionals.length !== 4) {
    throw new Error("Provide one and 100 Business JSONL files, optionally preceded by the previous pair");
  }
  const files = positionals.map(file => readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line)));
  const evidence = values.evidence ? JSON.parse(readFileSync(values.evidence, "utf8")) : {};
  const previous = files.length === 4 ? assessReports(files[0], files[1]) : undefined;
  const result = assessReports(files.at(-2), files.at(-1), evidence, previous);
  console.log(JSON.stringify(result));
  if (result.decision !== "eligible-for-review") process.exitCode = 1;
}
