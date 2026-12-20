import { expect, it } from "vitest";
import { growthCostFingerprint, type growthCostSources } from "../growth-cost-sources.js";

it("rejects unreported business calls and nonactual provider costs before fingerprinting",()=>{
  const source:ReturnType<typeof growthCostSources> = {
    usage:[{agent:"chief",charges:[{attemptId:"a",jobId:null,provider:"openai",status:"actual",costNanos:100}]}],
    reservedMills:0,reportedMills:0,unreportedCalls:0,unreportedReadCalls:0,pending:false,
  };
  expect(growthCostFingerprint(source)).toMatch(/^activity:/);
  for (const evidence of [
    {...source,unreportedCalls:1}, {...source,unreportedReadCalls:1}, {...source,pending:true},
    ...["pending","unresolved","estimated","actual"].map(status=>({...source,
      usage:[{agent:"chief",charges:[{...source.usage[0].charges[0],status,costNanos:status==="actual"?null:100}]}]})),
  ]) expect(growthCostFingerprint(evidence)).toBeNull();
});
