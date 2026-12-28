import { hash, type Dataset } from "./corpus.js";

// The reviewer receives only source evidence and unordered questions. Keep
// the author's family links, positive decisions and pair reasons out of band.
export function blindPacket(data: Dataset) {
  const observations = data.observations.map(({family, ...o}) => ({
    ...o, ...(o.source === "marketplace" ? {response:"platform-only",listing:o.listing ?? "buyer-request"} : {}),
  })).sort((a,b) => a.id.localeCompare(b.id));
  const pairs = data.pairs.map(({left,right}) => ({left,right}))
    .sort((a,b) => (a.left+a.right).localeCompare(b.left+b.right));
  return {split:data.split, now:data.now, digest:hash(data), observations, pairs};
}
