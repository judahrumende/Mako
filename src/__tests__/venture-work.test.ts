import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { createConfiguredAgent } from "../local-config.js";
import { pauseFleet } from "../state/fleet-state.js";
import { commercialJobAllowed, withCommercialJobs } from "../commerce/team-dispatch.js";
import { dispatchVenture, ventureJobId, ventureJobPending } from "../commerce/venture-work.js";
import { reconcileVentures, nextVenture } from "../commerce/ventures.js";
import { work } from "../agent/worker.js";

const gate = vi.hoisted(()=>({enabled:false,chat:vi.fn()}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>gate.enabled}));
vi.mock("../inference/openai-session.js",async orig=>({...await orig<typeof import("../inference/openai-session.js")>(),openAiStatus:()=>({connected:true})}));
vi.mock("../inference/chatgpt.js",()=>({createOpenAi:()=>({chat:gate.chat})}));

it("shares the capped Chief queue, rechecks retirement and executes one tool-free draft per generation",async()=>{
  const home=mkdtempSync(join(tmpdir(),"venture-work-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const chief="chief-of-staff";
  const now=Date.now();
  const snapshot={key:"demand:1",name:"Audit",brief:"Check scope",managerId:"lead",
    startedAt:now-4*86400000, exposure:10,netCents:0,pending:false,completed:true,priority:1,evidence:"Ten offers"};
  try {
    const dir=await createConfiguredAgent({id:chief,name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    const config=JSON.parse(readFileSync(file,"utf8"));
    writeFileSync(file,JSON.stringify({...config,providerChain:["chatgpt","openai"],unattended:{maxRequestNanos:10000000}}));
    const trial={...snapshot,managerId:"new",key:"demand:2",completed:false,exposure:0,evidence:"New test"};
    const other={...trial,key:"demand:3",managerId:"other",priority:0};
    reconcileVentures([snapshot],now);
    reconcileVentures([snapshot,trial,other],now+1);
    const v=nextVenture(now+2,ventureJobId)!;
    const next=nextVenture(now+3,ventureJobId)!;
    expect(v.generation).toBe(2);
    expect(v.lesson).toContain("No net return");
    const run=(item=v)=>dispatchVenture(item,Date.now());
    expect(run().status).toBe("blocked");
    gate.enabled=true;
    pauseFleet(true);
    expect(run().status).toBe("blocked");
    pauseFleet(false);
    const jobId=ventureJobId(v);
    expect(run()).toEqual({status:"queued",jobId});
    expect(ventureJobPending(jobId)).toBe(true);
    expect(commercialJobAllowed("other",jobId)).toBe(false);
    expect(run()).toEqual({status:"waiting",jobId});
    expect(run(next)).toEqual({status:"waiting"});
    gate.chat.mockResolvedValue({message:{content:"Draft"},finishReason:"stop"});
    expect(await work(chief,true)).toMatchObject({state:"succeeded",jobId});
    expect(gate.chat.mock.calls[0]).toHaveLength(1);
    expect(JSON.stringify(gate.chat.mock.calls[0])).toContain(v.lesson);
    expect(ventureJobPending(jobId)).toBe(false);
    expect(run({...v,evidence:"New billing"})).toEqual({status:"done",jobId});
    expect(withCommercialJobs(chief,j=>j.get(jobId)?.output,true)).toBe("Draft");
    expect(run(next).status).toBe("queued");
    reconcileVentures([trial],now+4);
    expect(await work(chief,true)).toMatchObject({state:"failed",jobId:ventureJobId(next)});
    expect(gate.chat).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
