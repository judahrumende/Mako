import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operationStore } from "../commerce/commercial-mandate.js";
import { nextVenture,reconcileVentures,venturePage,ventureTeamAllowed,type VentureInput } from "../commerce/ventures.js";

let home:string;
const now=Date.now(),hour=3600000;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"lifecycle-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
function input(n:number,overrides:Partial<VentureInput>={}):VentureInput{
  return {key:"demand:"+n,name:"Opportunity "+n,brief:"Private",startedAt:now-72*hour,
    exposure:10,netCents:null,pending:false,completed:false,priority:4000-n,evidence:"Measured",...overrides};
}

it("bounds 3,001 inputs, fills exactly one vacancy and replays without duplicate succession",()=>{
  const inputs=Array.from({length:3001},(_,i)=>input(i,{netCents:i===0?1200:null}));
  const start=performance.now();
  expect(reconcileVentures(inputs,now)).toEqual({active:3000,profitable:1,retired:0,capacity:3000});
  const first=performance.now();
  inputs[1]=input(1,{netCents:-500,completed:true});
  expect(reconcileVentures(inputs,now+1)).toMatchObject({active:3000,profitable:1,retired:1});
  const second=performance.now();
  expect(reconcileVentures(inputs,now+2)).toMatchObject({active:3000,retired:1});
  console.log("3,000 businesses in ms, admission / replacement / replay",[first-start,second-first,performance.now()-second].map(Math.round));
  const archived=venturePage("retired").items[0] as {id:string;successor:string};
  expect(venturePage("active",2990).items.at(-1)).toMatchObject({
    id:archived.successor,predecessor:archived.id,generation:2,name:"Opportunity 3000",lesson:expect.stringContaining("500")});
  expect(operationStore(false,db=>db.prepare("SELECT count(distinct managerId) FROM ventures WHERE state!='retired'").pluck().get())).toBe(3000);
  expect(venturePage().items[0]).toMatchObject({name:"Opportunity 0",state:"profitable"});
  expect(JSON.stringify(venturePage())).not.toContain("Private");
});

it("requires 72 hours, observed exposure, verified results and a clear queue",()=>{
  const trial=input(1,{netCents:0,completed:true});
  reconcileVentures([input(1)],now-hour);
  const v=nextVenture(now-hour,()=> "bound")!;
  expect(reconcileVentures([trial],now-1,()=>false).retired).toBe(0);
  for(const update of [{pending:true},{netCents:null},{exposure:0},{completed:false},{netCents:30}]){
    expect(reconcileVentures([{...trial,...update}],now,()=>false).retired).toBe(0);
  }
  const busy=vi.fn(()=>true);
  expect(reconcileVentures([trial],now,busy).retired).toBe(0);
  expect(busy).toHaveBeenCalledWith("bound");
  expect(reconcileVentures([trial],now,()=>false)).toMatchObject({active:0,retired:1});
  expect(ventureTeamAllowed(v.key)).toBe(false);
  expect(reconcileVentures([trial,input(2)],now+1).active).toBe(1);
  expect(venturePage().items[0]).toMatchObject({predecessor:v.id,generation:2});
});

it("suspends missing evidence, refuses stale writes, duplicate sources and invalid totals",()=>{
  reconcileVentures([input(1,{netCents:10})],now);
  expect(()=>reconcileVentures([input(1),input(1)],now)).toThrow();
  expect(()=>reconcileVentures([input(1,{netCents:NaN})],now)).toThrow();
  expect(()=>reconcileVentures([],now-1)).toThrow();
  expect(()=>reconcileVentures([],now,()=>false,42)).toThrow();
  expect(venturePage().profitable).toBe(1);
  expect(reconcileVentures([],now)).toMatchObject({active:1,profitable:0,retired:0});
  expect(nextVenture(now,()=> "blocked")).toBeUndefined();
});

it("archives a resolved service without double counting sales or retiring a pending team",()=>{
  const team=input(1,{key:"method-1-plan-1-1",managerId:"worker",pending:true});
  reconcileVentures([team],now);
  expect(reconcileVentures([{...team,resolved:true}],now).active).toBe(1);
  expect(reconcileVentures([{...team,pending:false,resolved:true}],now).retired).toBe(1);
  expect(venturePage("retired").items[0]).toMatchObject({netCents:null,reason:"Funded assignment closed."});
});

it("requires fresh funding before the same method can run again",()=>{
  const a=input(1,{key:"method-1-plan-1-v1",managerId:"worker",pending:true});
  reconcileVentures([a],now);
  reconcileVentures([{...a,pending:false,resolved:true}],now);
  expect(reconcileVentures([a],now+1).active).toBe(0);
  const next={...a,startedAt:now+2};
  expect(reconcileVentures([next],now+2)).toMatchObject({retired:1,active:1});
  expect(reconcileVentures([next],now+3)).toMatchObject({retired:1,active:1});
  expect(venturePage().items[0]).toMatchObject({generation:2});
  expect(venturePage("retired").items[0]).toMatchObject({generation:1,state:"retired"});
});

it("serializes competing dashboard processes at the last slot",async()=>{
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  const run=promisify(execFile);
  const base=input(0);
  reconcileVentures(Array.from({length:2999},(_,i)=>input(i)),now);
  const child=(key:string)=>run(process.execPath,["--import","tsx","--input-type=module","-e",`
    import { reconcileVentures } from "./src/commerce/ventures.ts";
    const base=${JSON.stringify(base)};
    const active=Array.from({length:2999},(_,i)=>({...base,key:'demand:'+i}));
    const result=reconcileVentures([...active,{...base,key:${JSON.stringify(key)}}],${now+1});
    console.log(result.active);
  `],{env:{...process.env,ARCHIPELAGO_HOME:home}});
  const results=await Promise.all([child("candidate-a"),child("candidate-b")]);
  expect(results.map(r=>r.stdout.trim())).toEqual(["3000","3000"]);
  expect(venturePage().active).toBe(3000);
  expect(operationStore(false,db=>db.prepare("SELECT count(*) FROM ventures WHERE key LIKE 'candidate-%'").pluck().get())).toBe(1);
});
