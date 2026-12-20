import {it,expect} from "vitest";
import Database from "better-sqlite3";
import {acquisitionSchema} from "../commerce/acquisition-ledger.js";
import {discoverySeries,sampleDiscovery} from "../commerce/discovery-monitor.js";
it("samples 3,000 scoped businesses, separating missing windows, zero yield and disputed buyers",()=>{
  const db=new Database(":memory:");
  try{
    const t=Date.UTC(2026,11,20);
    acquisitionSchema(db);
    db.exec("CREATE TABLE portfolio_buyers(id TEXT PRIMARY KEY,review INTEGER); INSERT INTO portfolio_buyers VALUES('a',0),('b',1)");
    const add=db.prepare("INSERT INTO acquisition_first VALUES(?,?,?)");
    add.run("0","a",t-1);add.run("1","a",t);add.run("1","b",t-30);add.run("outside","a",t-30);
    const ids=Array.from({length:3000},(_,i)=>String(i));
    expect(sampleDiscovery(db,ids,t+1)).toBe(3000);
    expect(sampleDiscovery(db,ids,t+10)).toBe(0);
    expect(sampleDiscovery(db,ids,t+300000)).toBe(3000);
    expect(discoverySeries(db,"0",t+300000)).toMatchObject({missingWindows:286,sampledFirstRelevant:1,rows:[{n:1},{n:0}]});
    expect(discoverySeries(db,"1",t+300000).rows.map(r=>r.n)).toEqual([0,1]);
    expect(discoverySeries(db,"2999",t+300000).rows.map(r=>r.n)).toEqual([0,0]);
    expect(discoverySeries(db,"outside",t+300000).rows).toEqual([]);
  }finally{db.close();}
});
