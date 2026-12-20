import {expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readCommercialProofProjection} from "../commerce/commercial-proof-projection.js";

it("provides one read-only projection for an unconfigured fleet",()=>{
  const home=mkdtempSync(join(tmpdir(),"commercial-proof-empty-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
  const projection=readCommercialProofProjection(1_700_000_000_000);
  expect(projection.funnel.cohorts).toEqual([]);
  expect(projection.feasibility.cohorts).toEqual([]);
  expect(projection.access).toEqual([]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
