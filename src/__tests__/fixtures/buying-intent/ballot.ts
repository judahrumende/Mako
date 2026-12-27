import { hash, type Dataset } from "./corpus.js";
import manifest from "./evaluation-manifest.json" with {type:"json"};

type Decision = boolean | null;
type ObservationVote = {
  id:string; buyer:string; occasion:string | null; demand:Decision; strongFit:Decision;
  restriction:"none" | "no_commercial_contact" | "channel_restricted" | "unresolved";
  scope:string; originalDate:number | null; tags:string[]; excerpt:string; rationale:string;
};
type PairVote = {left:string; right:string; sameBuyer:Decision; sameOccasion:Decision; rationale:string};
type Ballot = {
  reviewer:string; assessedAt:string; rubricVersion:"v1"; digest:string;
  observations:ObservationVote[]; pairs:PairVote[];
};

export const pairKey = ({left,right}: Pick<PairVote,"left"|"right">) => JSON.stringify([left,right].sort());

// Compare membership, never the spelling of reviewers' private group IDs.
function partition(rows:ObservationVote[], field:"buyer"|"occasion") {
  const groups = new Map<string,string[]>();
  for (const row of rows) {
    const key = row[field];
    if (key === null) continue;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(row.id);
  }
  const membership = new Map<string,string>();
  for (const ids of groups.values()) {
    const group = JSON.stringify(ids.sort());
    for (const id of ids) membership.set(id,group);
  }
  return membership;
}

function decisions(ballot:Ballot) {
  const buyers = partition(ballot.observations,"buyer"), occasions = partition(ballot.observations,"occasion");
  return {
    observations:new Map(ballot.observations.map(o => [o.id,{
      buyer:buyers.get(o.id),occasion:occasions.get(o.id),demand:o.demand,strongFit:o.strongFit,
      restriction:o.restriction,scope:o.scope,originalDate:o.originalDate,tags:JSON.stringify([...o.tags].sort()),
    }])),
    pairs:new Map(ballot.pairs.map(p => [pairKey(p),{sameBuyer:p.sameBuyer,sameOccasion:p.sameOccasion}])),
  };
}

function differences<T extends object>(a:T,b:T) {
  return (Object.keys(a) as (keyof T)[]).filter(k => a[k] !== b[k]);
}

function exact(row:unknown, keys:string) {
  const fields = keys.split(" ");
  return row !== null && typeof row === "object" && !Array.isArray(row)
    && Object.keys(row).length === fields.length && fields.every(key => Object.hasOwn(row,key));
}
const text = (s:unknown) => typeof s === "string" && !!s.trim();
const decision = (value:unknown) => value === null || typeof value === "boolean";

function timestamp(s:string) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(s)) return false;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === s.slice(0,19);
}

function validate(data:Dataset,digest:string,input:unknown):Ballot {
  const b = input as Ballot;
  if (!exact(b,"reviewer assessedAt rubricVersion digest observations pairs") ||
      !text(b.reviewer) || !timestamp(b.assessedAt) || b.rubricVersion !== "v1" || b.digest !== digest ||
      !Array.isArray(b.observations) || !Array.isArray(b.pairs)) throw Error("Invalid ballot provenance");
  const ids = new Set(data.observations.map(o => o.id));
  const rows = new Map<string,ObservationVote>();
  const owners = new Map<string,string>();
  for (const o of b.observations) {
    if (!exact(o,"id buyer occasion demand strongFit restriction scope originalDate tags excerpt rationale") ||
        !ids.delete(o.id) || !text(o.buyer) || !(o.occasion === null || text(o.occasion)) ||
        !decision(o.demand) || !decision(o.strongFit) || (o.strongFit === true && o.demand !== true) ||
        !["none","no_commercial_contact","channel_restricted","unresolved"].includes(o.restriction) ||
        typeof o.scope !== "string" || (o.restriction !== "none" && !text(o.scope)) ||
        !(o.originalDate === null || (Number.isSafeInteger(o.originalDate) && Math.abs(o.originalDate) <= 8.64e15)) ||
        !Array.isArray(o.tags) || !o.tags.every(text) || new Set(o.tags).size !== o.tags.length ||
        !text(o.excerpt) || !text(o.rationale)) throw Error("Invalid or duplicate observation vote: "+o?.id);
    if (o.occasion !== null) {
      if (owners.has(o.occasion) && owners.get(o.occasion) !== o.buyer) throw Error("Occasion crosses buyers");
      owners.set(o.occasion,o.buyer);
    }
    rows.set(o.id,o);
  }
  if (ids.size) throw Error("Missing observations");
  const keys = new Set(data.pairs.map(pairKey));
  for (const p of b.pairs) {
    if (!exact(p,"left right sameBuyer sameOccasion rationale") || !rows.has(p.left) || !rows.has(p.right) ||
        p.left === p.right || !keys.delete(pairKey(p)) || !decision(p.sameBuyer) ||
        !decision(p.sameOccasion) || !text(p.rationale)) throw Error("Invalid or duplicate pair vote");
    const a = rows.get(p.left)!, c = rows.get(p.right)!;
    if ((p.sameBuyer !== null && p.sameBuyer !== (a.buyer === c.buyer)) ||
        (p.sameOccasion !== null && p.sameOccasion !== (a.occasion !== null && a.occasion === c.occasion))) {
      throw Error("Pair contradicts observation groups: "+pairKey(p));
    }
  }
  if (keys.size) throw Error("Missing pairs");
  return b;
}

export function freezeReview(data:Dataset, inputs:unknown, final:unknown) {
  const digest = hash(data);
  if (data.split === "evaluation" && digest !== manifest.splits.evaluation.sha256) throw Error("Changed v1 casebook");
  if (!Array.isArray(inputs) || inputs.length !== 2) throw Error("Expected two votes");
  const votes = inputs.map(v => validate(data,digest,v));
  const adjudication = validate(data,digest,final);
  const reviewers = [...votes,adjudication].map(b => b.reviewer.trim().toLowerCase());
  if (new Set(reviewers).size !== 3) throw Error("Expected distinct reviewers");
  const [a,b] = votes.map(decisions);
  const disagreements = {
    observations:data.observations.map(({id}) => ({
      id,fields:differences(a.observations.get(id)!,b.observations.get(id)!),
    })).filter(row => row.fields.length),
    pairs:data.pairs.map(({left,right}) => {
      const key = pairKey({left,right});
      return {left,right,fields:differences(a.pairs.get(key)!,b.pairs.get(key)!)};
    }).filter(row => row.fields.length),
  };
  return {version:2 as const,digest,votes,adjudication,disagreements};
}
