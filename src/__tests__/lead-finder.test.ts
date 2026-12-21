import {describe,expect,it} from "vitest";
import {leadResearchBrief,leadResearchRank,type ResearchRow} from "../commerce/lead-finder.js";
import type {ProspectEvidence} from "../commerce/prospect-qualification.js";
const now=1_800_000_000_000;
const evidence:ProspectEvidence={identity:"buyer",source:"source",observedAt:now,fit:"match",need:"request",contact:"unknown",offerId:"offer",sourceKind:"request",fitEvidence:"supported"};
function row(id:string,e:ProspectEvidence,state="qualified"):ResearchRow {
  return {buyerId:id,firstSeenAt:now,evidence:e,buyerDisposition:"first",qualification:{state,score:60,reasons:[],contact:e.contact}};
}
describe("Lead Finder research",()=>{
  it("ranks dated supported requests above indirect signals without granting contact",()=>{
    const request=leadResearchRank(evidence,now);
    expect(request).toEqual({score:74,fit:9,signal:8,reach:3});
    expect(leadResearchRank({...evidence,sourceKind:"signal"},now).score).toBeLessThan(request.score);
    expect(evidence.contact).toBe("unknown");
  });
  it("excludes withdrawn, expired and unsuitable evidence",()=>{
    for(const e of [{...evidence,disposition:"withdrawn"},{...evidence,deadline:now},{...evidence,fitEvidence:"unsuitable" as const}])
      expect(leadResearchRank(e,now).score).toBe(0);
  });
  it("produces bounded stable shortlists and labels the evidence limitations",()=>{
    const rows=Array.from({length:15},(_,i)=>row(String(i),evidence));
    const brief=leadResearchBrief(rows,now);
    expect(brief.shortlist).toHaveLength(10);
    expect(brief.profile.qualified).toBe(15);
    expect(brief.profile.offers).toEqual([{offerId:"offer",observed:15,qualified:15}]);
    expect(brief.profile.paidCustomerProfile).toContain("verified payment");
    expect(leadResearchBrief([...rows].reverse(),now).shortlist).toEqual(brief.shortlist);
  });
});
