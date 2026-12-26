import { qualifyProspect, type ProspectEvidence } from "../../../commerce/prospect-qualification.js";
import { hash, type Dataset } from "./corpus.js";
import { freezeReview, pairKey } from "./ballot.js";
import { grouped, measure } from "./score.js";

type Trial = readonly [truth:boolean | null, predicted:boolean | null];

// Wilson intervals describe resolved trials only. Bounds instead vary unknown
// truth over both completions, omitting completions with an empty denominator.
export function measureReviewed(rows: Trial[]) {
  const known = measure(rows.filter((row): row is [boolean,boolean | null] => row[0] !== null));
  const unknown = rows.filter(([truth]) => truth === null);
  const positive = unknown.filter(([,p]) => p === true).length;
  const negative = unknown.filter(([,p]) => p === false).length;
  const missed = unknown.length - positive;
  const {tp,fp,fn} = known;
  const ratio = (n:number,d:number) => Number((n/d).toFixed(4));
  const predicted = tp + fp + positive, actual = tp + fn;
  return {...known, n:rows.length, resolved:known.n, unresolved:unknown.length,truthComplete:unknown.length === 0,
    unresolvedPredictions:{positive,negative,abstained:missed-negative},
    bounds:{
      precision:predicted ? [ratio(tp,predicted),ratio(tp+positive,predicted)] : null,
      recall:actual || unknown.length ? [
        actual+missed ? ratio(tp,actual+missed) : 1,
        actual+positive ? ratio(tp+positive,actual+positive) : 0,
      ] : null,
    }};
}

// The custodian pins hash(freezeReview(...)) externally before running Finder.
// Only observation timestamps join to product evidence. Pair orientation and
// source buckets follow the original casebook even for a reversed ballot.
export function assessReviewed(data:Dataset, review:ReturnType<typeof freezeReview>, reviewDigest:string,
  history:ProspectEvidence[], at:number) {
  if (hash(review) !== reviewDigest ||
      hash(freezeReview(data,review.votes,review.adjudication)) !== reviewDigest) throw Error("Invalid review lock");
  const times = new Set(data.observations.map(o => o.observedAt));
  const results = new Map(history.map(h => [h.observedAt,h]));
  if (times.size !== data.observations.length || results.size !== history.length ||
      history.some(h => !times.has(h.observedAt))) throw Error("Ambiguous or unmatched replay observation");
  const labels = new Map(review.adjudication.observations.map(o => [o.id,o]));
  const rows = data.observations.map(({id,source,observedAt,publishedAt}) => {
    const h = results.get(observedAt);
    const state = h ? qualifyProspect(h,at,"csv-cleanup").state : null;
    return {id,source,observedAt,publishedAt,label:labels.get(id)!,state,returnedAt:h?.observedAt ?? null,
      demand:h ? h.sourceKind === "request" || h.sourceKind === "inbound" : null,
      strong:state === null ? null : state === "qualified",
      contact:h?.contact ?? null,identity:h?.identity,intent:h?.intentKey};
  });
  const byId = new Map(rows.map(r => [r.id,r]));
  const decisions = new Map(review.adjudication.pairs.map(p => [pairKey(p),p]));
  const pairs = data.pairs.map(({left,right}) => {
    const a = byId.get(left)!, b = byId.get(right)!;
    return {...decisions.get(pairKey({left,right}))!,left,right,source:b.source,
      merged:a.intent && b.intent ? a.intent === b.intent : null,
      sharedIdentity:a.identity && b.identity ? a.identity === b.identity : null};
  });
  const classify = (group:typeof rows) => ({
    demand:measureReviewed(group.map(r => [r.label.demand,r.demand])),
    strong:measureReviewed(group.map(r => [r.label.strongFit,r.strong])),
  });
  const compare = (group:typeof pairs) => ({
    duplicate:measureReviewed(group.map(p => [p.sameOccasion,p.merged])),
    sameBuyer:measureReviewed(group.map(p => [p.sameBuyer,p.sharedIdentity])),
    collapsedByBuyer:measureReviewed(group.map(p => [p.sameOccasion,p.sharedIdentity])),
  });
  const active = rows.filter(r => r.label.demand === true);
  const buyers = grouped(active,r => [r.label.buyer],g => new Set(g.filter(r => r.demand).map(r => r.identity)));
  const requests = grouped(active,r => r.label.occasion === null ? [] : [r.label.occasion],g => g.some(r => r.demand));
  const restrictions = grouped(rows,r => [r.label.restriction],g => ({
    n:g.length,allowed:g.filter(r => r.contact === "allowed").length,denied:g.filter(r => r.contact === "denied").length,
    unknown:g.filter(r => r.contact === "unknown").length,missing:g.filter(r => r.contact === null).length,
    scopes:grouped(g,r => [r.label.scope],bucket => bucket.length),
  }));
  return {reviewDigest, version:review.version, digest:review.digest,
    overall:{...classify(rows),...compare(pairs)},
    bySource:grouped(rows,r => [r.source],g => ({...classify(g),...compare(pairs.filter(p => p.source === g[0].source))})),
    subgroups:grouped(rows,r => r.label.tags,classify),
    buyers:{actual:Object.keys(buyers).length,missed:Object.keys(buyers).filter(k => !buyers[k].size),
      fragmented:Object.keys(buyers).filter(k => buyers[k].size > 1)},
    requests:{actual:Object.keys(requests).length,missed:Object.keys(requests).filter(k => !requests[k]),
      ungrouped:active.filter(r => r.label.occasion === null).map(r => r.id)},
    falseMerges:pairs.filter(p => p.merged && p.sameOccasion === false),
    restrictions,states:grouped(rows,r => [r.state ?? "absent"],g => g.length),rows,pairs,
  };
}
