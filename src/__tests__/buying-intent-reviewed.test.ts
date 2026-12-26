import { expect, it } from "vitest";
import { assessReviewed, measureReviewed } from "./fixtures/buying-intent/reviewed-score.js";
import { corpus, hash, type Dataset } from "./fixtures/buying-intent/corpus.js";
import { freezeReview } from "./fixtures/buying-intent/ballot.js";

it("separates unresolved truth from Finder abstentions and bounds possible precision and recall", () => {
  expect(measureReviewed([[true,true],[true,null],[false,true],[null,true],[null,false],[null,null]])).toMatchObject({
    n:6, resolved:3, unresolved:3, unresolvedPredictions:{positive:1, negative:1, abstained:1},
    tp:1, fp:1, fn:1, tn:0, abstained:1, abstainedNegative:0,
    precision:{numerator:1, denominator:2, value:0.5}, recall:{numerator:1, denominator:2, value:0.5},
    bounds:{precision:[0.3333,0.6667], recall:[0.25,0.6667]},
  });
  expect(measureReviewed([[null,null]])).toMatchObject({
    resolved:0, unresolved:1, precision:{value:null}, recall:{value:null}, bounds:{precision:null,recall:[0,0]},
  });
});

function example() {
  const sample = corpus("development");
  const observations = sample.observations.slice(0, 3);
  const data:Dataset = {...sample,observations,pairs:[sample.pairs[0],sample.pairs[3]],
    labels:Object.fromEntries(observations.map(o => [o.id,sample.labels[o.id]]))};
  function ballot(reviewer:string) {
    return {reviewer,assessedAt:"2026-09-02T12:30:00.500Z",rubricVersion:"v1",digest:hash(data),
      observations:observations.map((o,i) => ({
        id:o.id,buyer:reviewer+"-buyer",occasion:reviewer+"-"+(i === 2 ? "second" : "first"),
        demand:true as boolean|null,strongFit:false as boolean|null,restriction:"none",scope:"none",
        originalDate:o.publishedAt,tags:["practice"],excerpt:o.text,rationale:"Same organisation, two lots.",
      })),
      pairs:data.pairs.map(({left,right},i) => ({left,right,sameBuyer:true as boolean|null,
        sameOccasion:(i === 0) as boolean|null,rationale:"Compare the lot references."}))};
  }
  const votes = [ballot("first"),ballot("second")], final = ballot("third");
  return {data,votes,final};
}

it("keeps both blind votes and the full adjudication, comparing partitions independently of group names or order", () => {
  const {data,votes,final} = example();
  votes[0].observations.reverse();
  const pair = votes[1].pairs[0];
  [pair.left,pair.right] = [pair.right,pair.left];
  votes[1].observations[0].strongFit = null;
  votes[1].pairs[1].sameOccasion = null;
  const review = freezeReview(data,votes,final);
  expect(review.version).toBe(2);
  expect(review.votes).toEqual(votes);
  expect(review.adjudication).toEqual(final);
  expect(review.disagreements).toEqual({
    observations:[{id:final.observations[0].id,fields:["strongFit"]}],
    pairs:[{left:final.pairs[1].left,right:final.pairs[1].right,fields:["sameOccasion"]}],
  });
});

it("rejects altered ballots, missing or substituted endpoints, invalid provenance and inconsistent decisions", () => {
  for (const corrupt of [
    ({votes}) => votes.pop(),
    ({votes,final}) => final.reviewer = votes[1].reviewer,
    ({votes}) => votes[1].digest = "0".repeat(64),
    ({final}) => final.assessedAt = "2026-02-30T10:22:00Z",
    ({final}) => final.rubricVersion = "v2",
    ({final}) => final.observations.pop(),
    ({final}) => final.observations[1] = final.observations[0],
    ({final}) => final.observations[0].id = "extra",
    ({final}) => Object.assign(final.observations[0],{strongFit:"false"}),
    ({final}) => Object.assign(final.observations[0],{extra:true}),
    ({final}) => final.observations[0].restriction = "unknown",
    ({final}) => final.observations[0].originalDate = 1.5,
    ({final}) => final.observations[0].rationale = " ",
    ({final}) => Object.assign(final.observations[0],{demand:false,strongFit:true}),
    ({final}) => final.pairs.pop(),
    ({final}) => final.pairs[1].right = final.pairs[0].right,
    ({final}) => final.pairs[0].right = final.pairs[0].left,
    ({final}) => final.pairs[0].left = final.pairs[1].right,
    ({final}) => final.pairs[0].sameBuyer = false,
    ({final}) => final.pairs[1].sameOccasion = true,
    ({data}) => data.observations[0].text = "edited",
  ] satisfies ((fixture:ReturnType<typeof example>) => unknown)[]) {
    const input = example();
    corrupt(input);
    expect(() => freezeReview(input.data,input.votes,input.final),String(corrupt)).toThrow();
  }
});

it("scores only the locked adjudication, preserving unresolved decisions, buyer splits, restrictions and evidence", () => {
  const {data,votes,final} = example();
  const [a,b,c] = final.observations;
  Object.assign(a,{demand:null,strongFit:false,restriction:"unresolved",scope:"unsure"});
  Object.assign(b,{demand:true,strongFit:null,restriction:"no_commercial_contact",scope:"all offers"});
  Object.assign(c,{buyer:"another",occasion:"other",strongFit:true,restriction:"channel_restricted",scope:"portal"});
  Object.assign(final.pairs[0],{sameOccasion:null});
  Object.assign(final.pairs[1],{sameBuyer:false});
  const review = freezeReview(data,votes,final);
  const lock = hash(review);
  const history = data.observations.slice(0,2).map(o => ({
    observedAt:o.observedAt,identity:"observed",intentKey:"combined",source:o.id,sourceKind:"request" as const,
    offerId:"csv-cleanup",fitEvidence:"supported" as const,contact:"unknown" as const,need:o.text,fit:"one file",
  }));
  const report = assessReviewed(data,review,lock,history,data.now);
  expect(report.overall).toMatchObject({
    demand:{tp:1,fp:0,fn:1,unresolved:1},strong:{tp:0,fp:1,fn:1,unresolved:1},
    sameBuyer:{tp:1,fn:0,unresolved:0},duplicate:{fp:0,unresolved:1,abstainedNegative:1},
  });
  expect(report.falseMerges).toEqual([]);
  expect(report.buyers).toMatchObject({actual:2,missed:["another"]});
  expect(report.requests).toMatchObject({actual:2,missed:["other"]});
  expect(report.restrictions.no_commercial_contact).toMatchObject({n:1,unknown:1});
  expect(report.restrictions.channel_restricted).toMatchObject({n:1,missing:1});
  expect(report.restrictions.unresolved.n).toBe(1);
  expect(report.rows[1].label).toEqual(b);
  expect(report.bySource[data.observations[1].source].strong.unresolved).toBe(1);
  expect(report.subgroups.practice.demand.unresolved).toBe(1);
  expect(report.reviewDigest).toBe(lock);
  review.votes[0].observations[0].rationale = "altered after freeze";
  expect(() => assessReviewed(data,review,lock,history,data.now)).toThrow(/lock/);
});

it("detects changed group membership even outside the labelled pair questions", () => {
  const {data,votes,final} = example();
  votes[0].observations[2].buyer = "new group";
  votes[0].pairs[1].sameBuyer = null;
  const review = freezeReview(data,votes,final);
  expect(review.disagreements.observations).toEqual(data.observations.map(({id}) => ({id,fields:["buyer"]})));
  expect(review.disagreements.pairs[0].fields).toEqual(["sameBuyer"]);
});

it("rejects forged disagreement records, ambiguous Finder history and altered versions", () => {
  const {data,votes,final} = example();
  const review = freezeReview(data,votes,final);
  const lock = hash(review);
  const h = {observedAt:data.observations[0].observedAt,identity:"a",source:"example",fit:"test",
    need:"one file",contact:"unknown" as const};
  expect(() => assessReviewed(data,review,lock,[h,h],data.now)).toThrow(/Ambiguous/);
  expect(() => assessReviewed(data,review,lock,[{...h,observedAt:1}],data.now)).toThrow(/unmatched/);
  review.disagreements.observations.push({id:"bogus",fields:["demand"]});
  expect(() => assessReviewed(data,review,hash(review),[],data.now)).toThrow(/lock/);
  Object.assign(review,{version:1,disagreements:{observations:[],pairs:[]}});
  expect(() => assessReviewed(data,review,hash(review),[],data.now)).toThrow(/lock/);
});

it("counts an actual false merge only on a resolved different occasion and flags insufficient truth", () => {
  const {data,votes,final} = example();
  final.pairs[1].sameBuyer = null;
  const review = freezeReview(data,votes,final);
  const history = data.observations.map(o => ({
    observedAt:o.observedAt,identity:"a",source:o.id,intentKey:"all",fit:"test",need:o.text,contact:"unknown" as const,
  }));
  const report = assessReviewed(data,review,hash(review),history,data.now);
  expect(report.falseMerges.map(p => p.right)).toEqual([final.observations[2].id]);
  expect(report.overall.duplicate).toMatchObject({tp:1,fp:1,unresolved:0,truthComplete:true});
  expect(report.overall.sameBuyer).toMatchObject({tp:1,fp:0,unresolved:1,truthComplete:false});
});
