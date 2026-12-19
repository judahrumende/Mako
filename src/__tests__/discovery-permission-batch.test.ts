import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {operationStore} from "../commerce/commercial-mandate.js";
import {resolveDiscoveryPermissions,sourceInventoryBatch} from "../commerce/discovery-scope.js";
import {readDiscoveryAccessBatch} from "../commerce/discovery-access.js";
import type {DiscoverySource,SourceScope} from "../commerce/discovery-scheduler.js";

const scope=(id:string):SourceScope=>({key:id,permission:"Research only",dailyPages:1,
  dailyCostCents:0,pageCostCents:0,intervalMs:1000});

it("reuses validated permissions for access evidence without reading the inventory again",()=>{
  const home=mkdtempSync(join(tmpdir(),"discovery-permissions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const source:DiscoverySource={id:"test",kind:"requests",
    inventory:vi.fn(id=>scope(id)),
    inventoryBatch:vi.fn(ids=>new Map(ids.map(id=>[id,scope(id)]))),
    read:async()=>{throw Error("No provider calls");}};
  try{
    operationStore(true,db=>{
      db.exec("CREATE TABLE discovery_attempts(businessId TEXT,sourceId TEXT,scopeKey TEXT,state TEXT,createdAt INTEGER)");
      db.prepare("INSERT INTO discovery_attempts VALUES(?,?,?,?,?)").run("a","test","a","complete",now);
      db.prepare("INSERT INTO discovery_attempts VALUES(?,?,?,?,?)").run("b","test","old","complete",now);
    });
    const permissions=resolveDiscoveryPermissions([source],new Map([["test",new Set(["a","b","c"])]]),now);
    const access=readDiscoveryAccessBatch(["a","b","c"].map(businessId=>({businessId,sourceId:"test"})),now,[source],permissions);
    expect(access.map(a=>a.state)).toEqual(["available","revoked","unknown"]);
    expect(source.inventoryBatch).toHaveBeenCalledTimes(1);
    expect(source.inventory).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("rejects invalid and failed batch scopes without falling back to unverified permissions",()=>{
  const source:DiscoverySource={id:"test",kind:"requests",inventory:vi.fn(id=>scope(id)),
    inventoryBatch:()=>new Map([["a",{...scope("a"),dailyPages:0}],["b",scope("b")]]),
    read:async()=>{throw Error("No provider calls");}};
  expect([...sourceInventoryBatch(source,["a","b"],Date.now()).keys()]).toEqual(["b"]);
  source.inventoryBatch=()=>{throw Error("Unavailable");};
  expect(sourceInventoryBatch(source,["a","b"],Date.now()).size).toBe(0);
  expect(source.inventory).not.toHaveBeenCalled();
});
