export type Segment={buyerTerms?:string[];needTerms?:string[];excludeTerms?:string[]};
const normal=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/\p{Script=Latin}+/gu,x=>x.normalize("NFD").replace(/\p{M}/gu,"")).replace(/[^\p{L}\p{M}\p{N}]+/gu," ").trim();

export function parseSegment(raw:Segment){
  const segment:Segment={};
  for(const key of ["buyerTerms","needTerms","excludeTerms"] as const){
    if(!Object.hasOwn(raw,key))continue;
    const terms=raw[key];
    if(!Array.isArray(terms)||!terms.length||terms.length>32 ||
       !terms.every(x=>typeof x==="string" && x.length<=96 && normal(x).length>=2))return;
    segment[key]=[...new Set(terms.map(normal))].sort();
  }
  return segment;
}

function contains(text:string,terms:string[]){
  const value=" "+normal(text)+" ";
  return terms.some(term=>/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(term)
    ?value.includes(term):value.includes(" "+term+" "));
}
export function inSegment(profile:Segment,buyer:string,need:string){
  return (!profile.buyerTerms || contains(buyer,profile.buyerTerms)) &&
    (!profile.needTerms || contains(need,profile.needTerms)) &&
    (!profile.excludeTerms || (!contains(buyer,profile.excludeTerms)&&!contains(need,profile.excludeTerms)));
}
