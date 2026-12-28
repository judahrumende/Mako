import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { freezeReview } from "./ballot.js";
import { corpus, hash, type Dataset } from "./corpus.js";
import { blindPacket } from "./review.js";
import lock from "./reviewed-manifest.json" with {type:"json"};

function verify(name:string, bytes:string, expected:string) {
  if (createHash("sha256").update(bytes).digest("hex") !== expected) throw Error("Invalid review input: "+name);
}

export function loadReview(data:Dataset) {
  const bytes = readFileSync(new URL("./reviewed.json.br",import.meta.url));
  const files:Record<string,string> = JSON.parse(brotliDecompressSync(bytes).toString());
  verify("manifest.json",files["manifest.json"],lock.adjudicationManifestSha256);
  const manifest = JSON.parse(files["manifest.json"]);
  files["input/457-evaluation.json"] = JSON.stringify(blindPacket(data),null,2);
  files["input/457-development.json"] = JSON.stringify(blindPacket(corpus("development")),null,2);
  const hashes:Record<string,string> = {...manifest.inputSha256,...manifest.filesSha256};
  for (const [name,digest] of Object.entries(hashes)) {
    // The original adjudicator scripts are not inputs to replaying frozen votes.
    if (name !== "adjudicate.py" && name !== "verify.py") verify(name,files[name],digest);
  }
  const votes = ["a","b"].map(id => JSON.parse(files["input/blind-"+id+"/ballot.json"]));
  const final = JSON.parse(files["ballot.json"]);
  // D used the same tag for source and type on 500 registry rows. Preserve
  // the original bytes above and count each row only once per subgroup.
  for (const row of final.observations) row.tags = [...new Set(row.tags)];
  const review = freezeReview(data,votes,final);
  if (manifest.versionId !== lock.version || hash(review) !== lock.reviewSha256) throw Error("Changed frozen review");
  return review;
}
