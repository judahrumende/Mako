import { expect, it } from "vitest";
import { qualifyProspect } from "../commerce/prospect-qualification.js";

it("ranks current offer requests above stale listings and weak mentions, with separate permission",()=>{
  const now=Date.UTC(2026,11,18);
  const day=86400000;
  const base={identity:"buyer",source:"public",observedAt:now-day,fit:"Evidence",need:"Request",
    contact:"unknown" as const,sourceKind:"request" as const,offerId:"csv-cleanup",fitEvidence:"supported" as const};
  const current=qualifyProspect({...base,deadline:now+day},now);
  const old=qualifyProspect({...base,observedAt:now-31*day},now);
  const mention=qualifyProspect({...base,sourceKind:"signal",fitEvidence:"unverified"},now);
  const unsuitable=qualifyProspect({...base,fitEvidence:"unsuitable"},now);
  expect(current.state).toBe("qualified");
  expect(current.contact).toBe("unknown");
  expect(current.reasons.join(" ")).toMatch(/request.*deadline|deadline.*request/i);
  expect(old.state).toBe("expired");
  expect(mention.state).toBe("watch");
  expect(unsuitable.state).toBe("rejected");
  expect(current.score).toBeGreaterThan(old.score);
  expect(current.score).toBeGreaterThan(mention.score);
  expect(current.score).toBeGreaterThan(unsuitable.score);
});
