// Run via reproduce.sh in the historical source archive. Emit only reviewed
// scores and raw replay evidence, never the author's provisional scores.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { corpus } from "./corpus.js";
import { loadReview } from "./frozen.js";
import { grouped } from "./score.js";
import { assessReviewed, measureReviewed } from "./reviewed-score.js";
import lock from "./reviewed-manifest.json" with {type:"json"};

const read = (name:string) => readFileSync(new URL(name,import.meta.url));
const sha = (bytes:Buffer) => createHash("sha256").update(bytes).digest("hex");
assert.equal(sha(read("../../../commerce/prospect-qualification.ts")),
  "d8ff8fa2abe405d7ae45cf313370aa5ac1488e920470b27108a69edb4a111cef","Wrong historical qualifier");
const data = corpus("evaluation");
const review = loadReview(data);
const bytes = brotliDecompressSync(read("history.json.br"));
assert.equal(sha(bytes),"4a597c09d6e260a002acb3ee27576af4efc43fc596923cb944956c9dd401e773");
const replay = JSON.parse(bytes.toString());
assert.equal(replay.at,data.now + 6000);
assert.deepEqual(replay.effects,{communication:0,externalFetch:0,allowed:0});
const report = assessReviewed(data,review,lock.reviewSha256,replay.history,replay.at);
assert.equal(report.rows.length,3550);
assert.equal(report.pairs.length,1500);
const unsupported = report.rows.filter(r => Object.hasOwn(replay.unsupported,r.id));
assert.equal(unsupported.length,50);
assert.equal(Object.keys(replay.unsupported).length,unsupported.length);
assert.ok(unsupported.every(r => r.returnedAt === null && r.label.demand === null && r.label.strongFit === null));
assert.equal(report.subgroups.directory.demand.n,500);
assert.equal(report.overall.demand.unresolved,50);
assert.equal(report.overall.strong.unresolved,50);
assert.equal(report.overall.duplicate.recall.denominator,750);
assert.equal(report.overall.sameBuyer.recall.denominator,1250);
assert.equal(report.requests.actual,1000);
// Use D’s right-endpoint tags for overlapping purchase subgroups, just as
// the source buckets use the original right endpoint, independent of truth.
const tags = new Map(report.rows.map(row => [row.id,row.label.tags]));
const pairSubgroups = grouped(report.pairs,p => tags.get(p.right)!,group => ({
  duplicate:measureReviewed(group.map(p => [p.sameOccasion,p.merged])),
  sameBuyer:measureReviewed(group.map(p => [p.sameBuyer,p.sharedIdentity])),
  collapsedByBuyer:measureReviewed(group.map(p => [p.sameOccasion,p.sharedIdentity])),
}));
console.log(JSON.stringify({report,pairSubgroups,replay}));
