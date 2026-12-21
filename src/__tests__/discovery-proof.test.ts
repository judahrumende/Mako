import Database from "better-sqlite3";
import {it,expect} from "vitest";
import {discoveryProof} from "../commerce/discovery-proof.js";
import {acquisitionSchema} from "../commerce/acquisition-ledger.js";
it("counts the same active businesses across completed UTC days and rejects empty, missing or disputed cohorts",()=>{
  const db=new Database(":memory:");
  try{
    acquisitionSchema(db);
    db.exec("CREATE TABLE portfolio_buyers(id TEXT PRIMARY KEY,review INTEGER); INSERT INTO portfolio_buyers VALUES('known',0),('disputed',1)");
    const now=Date.UTC(2026,11,20,12),midnight=Date.UTC(2026,11,20);
    const save=db.prepare("INSERT INTO acquisition_first VALUES(?,?,?)");
    save.run("a","known",midnight-1);
    save.run("b","known",midnight);
    save.run("b","disputed",midnight-1);
    save.run("inactive","known",midnight-1);
    const result=discoveryProof(db,["a","b","a"],2,now);
    expect(result.met).toBe(false);
    expect(result.individual).toBeUndefined();
    expect(discoveryProof(db,["a","b","a"],2,now,true).individual).toEqual([
      {businessId:"a",firstRelevant:[0,1,0]},{businessId:"b",firstRelevant:[0,0,1]}]);
    expect(result.daily.map(d=>[d.firstRelevantPairs,d.minimum,d.complete,d.missingPairs]))
      .toEqual([[0,0,true,200000],[1,0,true,199999],[1,0,false,199999]]);
    expect(discoveryProof(db,[],1,now).met).toBe(false);
    expect(()=>discoveryProof(db,[],0,now)).toThrow();
  }finally{db.close();}
});
