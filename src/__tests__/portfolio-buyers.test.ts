import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordBuyerObservation, claimBuyerContact, suppressBuyerContact, buyerCounts } from "../commerce/portfolio-buyers.js";

const homes:string[]=[];
afterEach(()=>{vi.unstubAllEnvs(); for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
function setup(){
  const home=mkdtempSync(join(tmpdir(),"mako-buyers-")); homes.push(home); vi.stubEnv("ARCHIPELAGO_HOME",home);
}
const observation=(identity:string,aliases:string[]=[],observedAt=100)=>({
  identity,aliases,source:"registry:1",observedAt,fit:"Relevant",need:"Requested review",contact:"unknown" as const
});
it("counts a buyer once per Business and once in the portfolio across aliases and replay",()=>{
  setup();
  expect(recordBuyerObservation("a",{...observation("org:1",["domain:example.com","person@example.com"]),intentKey:"window-1"}).disposition).toBe("first");
  expect(recordBuyerObservation("a",observation("person@example.com")).disposition).toBe("repeat");
  expect(recordBuyerObservation("b",observation("domain:example.com")).disposition).toBe("first");
  expect(recordBuyerObservation("a",{...observation("org:1",[],200),intentKey:"window-2"}).disposition).toBe("renewed");
  expect(recordBuyerObservation("a",{...observation("org:1",[],200),intentKey:"window-2"}).disposition).toBe("replay");
  expect(buyerCounts()).toEqual({businesses:2,union:1});
  expect(buyerCounts("a")).toEqual({firstSeen:1,renewed:1});
});
it("keeps one responsible Business across restarts and applies withdrawals across aliases",()=>{
  setup();
  recordBuyerObservation("a",observation("org:1",["domain:example.com","one@example.com"]));
  expect(claimBuyerContact("a","one@example.com")).toBe("allowed");
  expect(claimBuyerContact("b","two@example.com")).toBe("denied");
  suppressBuyerContact("one@example.com");
  expect(claimBuyerContact("a","two@example.com")).toBe("suppressed");
  expect(claimBuyerContact("b","one@example.com")).toBe("suppressed");
});
it("holds contradictory identity links for review",()=>{
  setup();
  recordBuyerObservation("a",observation("org:1"));
  recordBuyerObservation("b",observation("org:2"));
  expect(recordBuyerObservation("a",observation("org:1",["org:2"],200)).disposition).toBe("review");
  expect(claimBuyerContact("a","org:1")).toBe("review");
  expect(claimBuyerContact("b","org:2")).toBe("review");
});
it("honours withdrawals across prefixed and bare email identities in either order",()=>{
  setup();
  suppressBuyerContact("email:Buyer@example.com");
  expect(claimBuyerContact("a","buyer@example.com")).toBe("suppressed");
  suppressBuyerContact("other@example.com");
  expect(claimBuyerContact("a","EMAIL:Other@example.com")).toBe("suppressed");
});
it("honours withdrawals stored under the older prefixed email key",async()=>{
  setup();
  const {operationStore}=await import("../commerce/commercial-mandate.js");
  const {createHash}=await import("node:crypto");
  recordBuyerObservation("a",observation("org:seed"));
  const legacy=createHash("sha256").update("email:email:buyer@example.com").digest("hex");
  operationStore(true,db=>{
    db.prepare("INSERT INTO portfolio_buyer_withdrawals VALUES(?,?)").run(legacy,100);
  });
  expect(claimBuyerContact("a","buyer@example.com")).toBe("suppressed");
});
