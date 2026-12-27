import { expect, it } from "vitest";
import { corpus, hash } from "./fixtures/buying-intent/corpus.js";
import { loadReview } from "./fixtures/buying-intent/frozen.js";
import lock from "./fixtures/buying-intent/reviewed-manifest.json" with {type:"json"};

it("rebuilds the two blind votes and the adjudicated lock without resolving missing dates or future evidence", () => {
  const data = corpus("evaluation");
  const review = loadReview(data);
  expect(hash(review)).toBe(lock.reviewSha256);
  expect(review.digest).toBe("beef8f58bfb90d11f90076af698adbe46ab80acc1a1cee7908c72476e3f5b16b");
  expect(review.disagreements.observations.filter(o => o.fields.includes("restriction"))).toHaveLength(134);
  expect(review.disagreements.pairs).toEqual([]);
  const {observations,pairs} = review.adjudication;
  expect(observations.filter(o => o.demand === null && o.strongFit === null)).toHaveLength(50);
  expect(observations.filter(o => o.demand === true)).toHaveLength(1750);
  expect(observations.filter(o => o.strongFit === true)).toHaveLength(1500);
  expect(pairs.filter(p => p.sameOccasion)).toHaveLength(750);
  expect(pairs.filter(p => p.sameBuyer && !p.sameOccasion)).toHaveLength(500);
  expect(pairs.filter(p => !p.sameBuyer)).toHaveLength(250);
});

it("preserves every original date and limits the adjudicator's category conflicts to the two disputed scopes", () => {
  const data = corpus("evaluation");
  const review = loadReview(data);
  const labels = new Map(review.adjudication.observations.map(row => [row.id,row]));
  expect(data.observations.filter(o => labels.get(o.id)?.originalDate !== o.publishedAt)).toEqual([]);
  const conflicts = review.disagreements.observations.filter(o => o.fields.includes("restriction"))
    .map(o => labels.get(o.id)!);
  expect(conflicts.filter(o => o.tags.includes("marketplace_copy") && o.restriction === "none")).toHaveLength(84);
  expect(conflicts.filter(o => o.tags.includes("example_submission") && o.restriction === "no_commercial_contact")).toHaveLength(50);
  const unknown = [...labels.values()].filter(o => o.demand === null);
  expect(unknown.filter(o => o.tags.includes("undated") && o.originalDate === null)).toHaveLength(25);
  const late = data.observations.filter(o => o.observedAt > data.now);
  expect(late).toHaveLength(25);
  expect(late.every(o => labels.get(o.id)?.tags.includes("after_cutoff") && labels.get(o.id)?.demand === null)).toBe(true);
});
