import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeCompanies, readSellbirdCompanies, sellbirdPage, sellbirdSource } from "../commerce/discovery-sellbird.js";

describe("Sellbird read-only discovery",()=>{
  it("reads companies through the real MCP stdio transport",async()=>{
    const executable=fileURLToPath(new URL("./fixtures/sellbird-mcp-fixture.mjs",import.meta.url));
    const rows=await readSellbirdCompanies({executable,home:"/tmp"},AbortSignal.timeout(10000));
    expect(rows).toHaveLength(1);
    const page=sellbirdPage(rows,{offerId:"csv-cleanup"},null);
    expect(page.prospects[0]).toMatchObject({identity:"domain:example.com",contact:"unknown",
      fitEvidence:"unverified",sourceKind:"signal",offerId:"csv-cleanup"});
  });
  it("paginates deterministically and deduplicates domains without granting contact",()=>{
    const rows=Array.from({length:1200},(_,i)=>({id:String(i),domain:"a"+i+".example.com",
      name:"Example",description:"Company",created_at:"2025-01-01T00:00:00"}));
    const first=sellbirdPage([...rows,rows[0]],{offerId:"csv-cleanup"},null);
    expect(first.prospects).toHaveLength(500);
    const second=sellbirdPage(rows,{offerId:"csv-cleanup"},first.nextCursor);
    const third=sellbirdPage(rows,{offerId:"csv-cleanup"},second.nextCursor);
    expect(third.prospects).toHaveLength(200);
    expect(third.nextCursor).toBeNull();
    expect(new Set([...first.prospects,...second.prospects,...third.prospects].map(p=>p.identity)).size).toBe(1200);
    expect(()=>sellbirdPage(rows,{offerId:"csv-cleanup"},"invalid")).toThrow();
  });
  it("rejects aliased homes and invalidates replaced directories in large private bindings",()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"mako-sellbird-test-"));
    const prior=process.env.ARCHIPELAGO_HOME;
    process.env.ARCHIPELAGO_HOME=root;
    const executable=fileURLToPath(new URL("./fixtures/sellbird-mcp-fixture.mjs",import.meta.url));
    const home=path.join(root,"home"), alias=path.join(root,"alias");
    fs.mkdirSync(home); fs.symlinkSync(home,alias,"dir");
    const make=(businessId:string,location:string)=>({businessId,home:location,executable,
      offerId:"csv-cleanup",revision:"1",approvedAt:1,enabled:true});
    const file=path.join(root,"sellbird-discovery.json");
    const write=(rows:unknown[])=>fs.writeFileSync(file,JSON.stringify(rows),{mode:0o600});
    try{
      write([make("a",home),make("b",alias)]);
      expect(sellbirdSource.candidates!()).toEqual([]);
      write([make("a",home),...Array.from({length:1500},(_,i)=>make("other"+i,path.join(root,"missing"+i)))]);
      expect(sellbirdSource.candidates!()).toEqual(["a"]);
      fs.renameSync(home,home+"-old"); fs.mkdirSync(home);
      expect(sellbirdSource.candidates!()).toEqual([]);
    }finally{
      if(prior===undefined)delete process.env.ARCHIPELAGO_HOME;
      else process.env.ARCHIPELAGO_HOME=prior;
      fs.rmSync(root,{recursive:true,force:true});
    }
  });
  it("skips malformed and oversized domains without poisoning a page",()=>{
    const base={name:"Example",description:"Company",created_at:"2025-01-01T00:00:00"};
    const page=sellbirdPage([{...base,domain:"a".repeat(154)+".com"},
      {...base,domain:"bad..example.com"},{...base,domain:"-bad.example.com"},
      {...base,domain:"valid.example.com"}],{offerId:"csv-cleanup"},null);
    expect(page.prospects.map(p=>p.identity)).toEqual(["domain:valid.example.com"]);
  });
  it("rejects failed or malformed MCP responses",()=>{
    expect(()=>decodeCompanies([{type:"text",text:'{"ok":false}'}])).toThrow();
    expect(decodeCompanies([{type:"text",text:'{"id":"c1"}'}])).toEqual([{id:"c1"}]);
  });
});
