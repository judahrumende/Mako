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
