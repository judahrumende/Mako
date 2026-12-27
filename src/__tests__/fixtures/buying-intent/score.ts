import { qualifyProspect, type ProspectEvidence } from "../../../commerce/prospect-qualification.js";
import type { Dataset } from "./corpus.js";

type Trial = readonly [actual: boolean, predicted: boolean | null];
const round = (n: number) => Number(n.toFixed(4));

function rate(numerator: number, denominator: number) {
  if (!denominator) return {numerator, denominator, value:null, interval95:null};
  const z = 1.959964, p = numerator / denominator, d = 1 + z*z/denominator;
  const centre = (p + z*z/(2*denominator)) / d;
  const margin = z * Math.sqrt((p*(1-p) + z*z/(4*denominator))/denominator) / d;
  return {numerator, denominator, value:round(p),
    interval95:[round(Math.max(0,centre-margin)),round(Math.min(1,centre+margin))]};
}

// An abstained positive is already in FN. Abstained negatives are reported
// separately, never credited as correct rejections.
export function measure(rows: Trial[]) {
  let tp=0, fp=0, fn=0, tn=0, abstained=0, abstainedNegative=0;
  for (const [actual,predicted] of rows) {
    if (predicted === null) abstained++;
    if (actual) predicted ? tp++ : fn++;
    else if (predicted === null) abstainedNegative++;
    else predicted ? fp++ : tn++;
  }
  return {n:rows.length,tp,fp,fn,tn,abstained,abstainedNegative,
    precision:rate(tp,tp+fp), recall:rate(tp,tp+fn)};
}

export function grouped<T, R>(rows: T[], keys: (row:T) => string[], score: (group:T[]) => R) {
  const groups = new Map<string,T[]>();
  for (const row of rows) for (const key of keys(row)) {
    const bucket = groups.get(key) ?? [];
    bucket.push(row);
    groups.set(key,bucket);
  }
  return Object.fromEntries([...groups].map(([key,bucket]) => [key,score(bucket)]));
}

// Observation time is an opaque, unique join key for this replay only.
// Neither family nor the expected purchasing occasion enters the Finder.
export function assess(data: Dataset, history: ProspectEvidence[], at: number) {
  const byTime = new Map(history.map(h => [h.observedAt,h]));
  const timestamps = new Set(data.observations.map(o => o.observedAt));
  if (byTime.size !== history.length || history.some(h => !timestamps.has(h.observedAt))) {
    throw Error("Ambiguous or unmatched replay observation");
  }
  const rows = data.observations.map(o => {
    const h = byTime.get(o.observedAt);
    const label = data.labels[o.id];
    const state = h ? qualifyProspect(h,at,"csv-cleanup").state : null;
    return {
      id:o.id, family:o.family, source:o.source, label, state,
      publishedAt:o.publishedAt, observedAt:o.observedAt, returnedAt:h?.observedAt ?? null,
      demand:h ? h.sourceKind === "request" || h.sourceKind === "inbound" : null,
      strong:state === null ? null : state === "qualified",
      contact:h?.contact ?? null, identity:h?.identity, intent:h?.intentKey,
    };
  });
  const byId = new Map(rows.map(r => [r.id,r]));
  const pairs = data.pairs.map(p => {
    const a = byId.get(p.left)!, b = byId.get(p.right)!;
    return {...p, source:b.source,
      merged:a.intent && b.intent ? a.intent === b.intent : null,
      sharedIdentity:a.identity && b.identity ? a.identity === b.identity : null,
      sameBuyer:a.family === b.family};
  });
  const classify = (group: typeof rows) => ({
    demand:measure(group.map(r => [r.label.demand,r.demand])),
    strong:measure(group.map(r => [r.label.strong,r.strong])),
  });
  const compare = (group: typeof pairs) => ({
    duplicate:measure(group.map(p => [p.duplicate,p.merged])),
    sameBuyer:measure(group.map(p => [p.sameBuyer,p.sharedIdentity])),
    // Counterfactual cost of treating every shared identity as one purchase.
    collapsedByBuyer:measure(group.map(p => [p.duplicate,p.sharedIdentity])),
  });
  const active = rows.filter(r => r.label.demand);
  const families = grouped(active,r => [r.family],group => new Set(group.filter(r => r.demand).map(r => r.identity)));
  const requests = grouped(active,r => [r.label.request!],group => group.some(r => r.demand));
  const missed = Object.keys(families).filter(f => !families[f].size);
  const fragmented = Object.keys(families).filter(f => families[f].size > 1);
  const restricted = rows.filter(r => r.label.tags.includes("restriction"));
  const bySource = Object.fromEntries([...new Set(rows.map(r => r.source))].map(source => [source,{
    ...classify(rows.filter(r => r.source === source)), ...compare(pairs.filter(p => p.source === source)),
  }]));
  return {
    overall:{...classify(rows),...compare(pairs)}, bySource,
    subgroups:grouped(rows,r => r.label.tags,classify), pairGroups:grouped(pairs,p => [p.reason],compare),
    buyers:{actual:Object.keys(families).length, missed, fragmented},
    requests:{actual:Object.keys(requests).length, missed:Object.keys(requests).filter(key => !requests[key])},
    falseMerges:pairs.filter(p => p.merged && !p.duplicate),
    restrictions:{explicit:restricted.length, denied:restricted.filter(r => r.contact === "denied").length,
      allowed:restricted.filter(r => r.contact === "allowed").length, unknown:restricted.filter(r => r.contact === "unknown").length,
      missing:restricted.filter(r => r.contact === null).length},
    states:grouped(rows,r => [r.state ?? "absent"],group => group.length),
    rows, pairs,
  };
}
