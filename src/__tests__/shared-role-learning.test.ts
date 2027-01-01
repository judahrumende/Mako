import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { submitAutomaticAgentMessage } from "../conversations/conversation-admission.js";
import { agentConversation } from "../conversations/history.js";
import { dispatchAgentMessage } from "../agent/conversation-dispatch.js";
import { expect, it, vi } from "vitest";
import { createConfiguredAgent, setUnattended, stateFile } from "../local-config.js";
import { createDatabase } from "../state/database.js";
import { JobStore } from "../state/jobs.js";
import { work } from "../agent/worker.js";
import { workspaceJob } from "../jobs/workspace-reads.js";
import { OPENROUTER_MODEL } from "../inference/openrouter.js";
import { roleLearningList, roleLearningReview } from "../skills/role-learning.js";
import { activeSharedLearning, sharedLearningCommand } from "../skills/shared-learning.js";

it("shares only validated guidance, retains Job pins and restores the previous version after a regression", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-shared-learning-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  let mode: "good" | "bad" | "reuse" | "chief" = "good";
  let turns = 0;
  let chiefVersion=0;
  let baselinePromptMatched=false;
  let candidatePromptMatched=false;
  let candidateFailureDispatched=false;
  let hold: {entered:()=>void; release:Promise<void>} | undefined;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (raw.includes("Which shared lessons are available?")) {
      const useful = raw.includes("Verify the saved report against both catalogs") && !raw.includes("PrivateBuyer");
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ id: "lesson-answer", model: OPENROUTER_MODEL,
        usage: { prompt_tokens: 30, completion_tokens: 8, cost: 0 },
        choices: [{ message: { content: useful ? "Verify both catalogs." : "No guidance." } }] }));
      return;
    }
    if (hold) {
      const gate=hold;
      hold=undefined;
      gate.entered();
      await gate.release;
    }
    const action = (name: string, args: object) => ({ id:name, type:"function", function:{name,arguments:JSON.stringify(args)} });
    const baselineInstruction="Verify the saved report against both catalogs";
    const candidateInstruction="Check every changed, added and removed SKU before marking the report complete.";
    if(mode==="reuse" && raw.includes(baselineInstruction) && !raw.includes(candidateInstruction)) baselinePromptMatched=true;
    if(mode==="bad"){
      const message=raw.includes(candidateInstruction)
        ? (candidatePromptMatched=true,
          candidateFailureDispatched
            ? {content:"Report finished."}
            : (candidateFailureDispatched=true,{tool_calls:[action("write_file",{path:"supplier-price-changes.json",content:"[]"})]}))
        : {tool_calls:[action("skill_view",{name:"catalog-report-correction",file:"SKILL.md"})]};
      response.setHeader("Content-Type","application/json");
      response.end(JSON.stringify({id:"shared-"+(++turns),model:OPENROUTER_MODEL,
        usage:{prompt_tokens:30,completion_tokens:8,cost:0},choices:[{message}]}));
      return;
    }
    const calls = mode === "chief" ? [action("share_role_guidance",{action:"share",source:"alpha",target:"beta",version:chiefVersion,recipe:0})]
      : mode === "reuse" ? [action("skill_view",{name:"catalog-report-correction",file:"SKILL.md"}),action("prepare_catalog_report",{})]
      : [action("prepare_catalog_report",{})];
    response.setHeader("Content-Type","application/json");
    response.end(JSON.stringify({id:"shared-"+(++turns),model:OPENROUTER_MODEL,
      usage:{prompt_tokens:30,completion_tokens:8,cost:0},
      choices:[{message:turns%2 ? {tool_calls:calls} : {content:"Report finished."}}]}));
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No fixture server");
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",`http://127.0.0.1:${address.port}`);
  try {
    const dirs: Record<string,string> = {};
    for (const id of ["alpha","beta","manager","other-manager","chief-of-staff"]) {
      dirs[id] = await createConfiguredAgent({id,name:id,instructions:"Compare catalogs.",openRouterKey:"test-key"});
      setUnattended(dirs[id],{dailyLimitNanos:10000,lifetimeLimitNanos:20000,maxRequestNanos:1000});
    }
    fs.writeFileSync(path.join(home,"skill-roles.json"),JSON.stringify({roles:[
      {business:"source",role:"analyst",agent:"alpha",skills:[],catalogReportSchedule:"supplier"},
      {business:"target",role:"analyst",agent:"beta",skills:[],catalogReportSchedule:"supplier"},
      {business:"source",role:"manager",agent:"manager",skills:[]},
      {business:"target",role:"manager",agent:"other-manager",skills:[]}
    ]}));
    for (const id of ["alpha","beta"]) {
      const ws=path.join(dirs[id]!,"workspace");
      fs.writeFileSync(path.join(ws,"catalog-before.json"),'{"PrivateBuyer":100}');
      fs.writeFileSync(path.join(ws,"catalog-after.json"),'{"PrivateBuyer":120}');
      const db=createDatabase(stateFile(dirs[id]!));
      try { new JobStore(db.raw).schedule("supplier","Compare catalogs.",300000,Date.now()); } finally { db.close(); }
    }
    expect((await work("alpha",true)).state).toBe("succeeded");
    const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+300001);
    try {
      fs.writeFileSync(path.join(dirs.alpha!,"workspace","catalog-after.json"),'{"PrivateBuyer":140}');
      expect((await work("alpha",true)).state).toBe("succeeded");
      const candidate=roleLearningList("manager","alpha").find(x=>x.status==="candidate")!;
      roleLearningReview("manager","alpha",candidate.version,"promote");
      const command=(action:string, extra:Record<string,unknown>={})=>sharedLearningCommand("chief-of-staff",{action,...extra});
      expect(()=>sharedLearningCommand("other-manager",{action:"share",source:"alpha",version:candidate.version,target:"beta"})).toThrow();
      expect(()=>roleLearningList("other-manager","alpha")).toThrow();
      expect(()=>command("share",{source:"alpha",version:candidate.version,target:"beta",requiredTools:["send_email"]})).toThrow();
      chiefVersion=candidate.version;
      mode="chief";
      const chiefDb=createDatabase(stateFile(dirs["chief-of-staff"]!));
      try { new JobStore(chiefDb.raw).enqueue("Review and share validated catalog guidance."); } finally { chiefDb.close(); }
      expect((await work("chief-of-staff",true)).state).toBe("succeeded");
      const shared=(command("list") as {versions:{version:number}[]}).versions[0]!;
      expect(JSON.stringify(command("list"))).not.toContain("PrivateBuyer");
      const lesson = submitAutomaticAgentMessage("chief-of-staff", { id: randomUUID(), text: "Which shared lessons are available?" });
      await dispatchAgentMessage("chief-of-staff");
      expect(agentConversation("chief-of-staff", lesson.conversationId).messages[0].output).toBe("Verify both catalogs.");
      mode="reuse";
      const baselineStarted=performance.now();
      const first=await work("beta",true);
      const baselineElapsedMs=Math.max(0,Math.round(performance.now()-baselineStarted));
      expect(first.state).toBe("succeeded");
      expect(workspaceJob("beta",first.jobId!)?.skillPins).toMatchObject([{name:"catalog-report-correction",viewed:true}]);
      const second=command("share",{source:"alpha",version:candidate.version,target:"beta",recipe:1}) as {version:number};
      expect(second.version).not.toBe(shared.version);
      mode="bad";
      clock.mockReturnValue(Date.now()+300001);
      const candidateStarted=performance.now();
      const failed=await work("beta",true);
      const candidateElapsedMs=Math.max(0,Math.round(performance.now()-candidateStarted));
      expect(failed.state).toBe("needs_review");
      expect(baselinePromptMatched).toBe(true);
      expect(candidatePromptMatched).toBe(true);
      const listed=command("list") as {versions:{version:number;outcomes:{verified:number}[]}[]};
      expect(listed.versions.find(v=>v.version===second.version)?.outcomes).toMatchObject([{verified:0}]);
      expect(command("rollback",{target:"beta",version:second.version})).toMatchObject({restored:shared.version});
      const restoredGuidance=activeSharedLearning({business:"target",role:"analyst",agent:"beta",
        skills:[],catalogReportSchedule:"supplier"});
      expect(restoredGuidance?.item.origin).toBe(`Chief shared guidance v${shared.version}`);
      expect(JSON.stringify(restoredGuidance)).not.toMatch(/PrivateBuyer|alpha|manager|source|customer@/);
      expect(()=>command("rollback",{target:"beta",version:second.version})).toThrow();
      expect((command("list") as {versions:unknown[]}).versions).toContainEqual(expect.objectContaining({
        version:shared.version,status:"active",reviews:expect.arrayContaining([expect.objectContaining({decision:"restore"})])
      }));
      mode="reuse";
      const futureDb=createDatabase(stateFile(dirs.beta!));
      let futureJobId:string;
      try { futureJobId=new JobStore(futureDb.raw).enqueue("Compare catalogs."); }
      finally { futureDb.close(); }
      const future=await work("beta",true);
      expect(future.state).toBe("succeeded");
      expect(workspaceJob("beta",futureJobId!)?.skillPins).toMatchObject([
        {name:"catalog-report-correction",origin:`Chief shared guidance v${shared.version}`}
      ]);
      const db=createDatabase(stateFile(dirs.beta!));
      try { new JobStore(db.raw).review(failed.jobId!,"failed"); } finally { db.close(); }
      mode="reuse";
      clock.mockReturnValue(Date.now()+300001);
      let entered!:()=>void, release!:()=>void;
      const started=new Promise<void>(resolve=>{entered=resolve;});
      const resume=new Promise<void>(resolve=>{release=resolve;});
      hold={entered,release:resume};
      const pending=work("beta",true);
      await started;
      // Retiring the version while a Job is running must preserve its pin.
      command("rollback",{target:"beta",version:shared.version});
      release();
      const restored=await pending;
      expect(restored.state).toBe("succeeded");
      expect(workspaceJob("beta",restored.jobId!)?.skillPins).toEqual(workspaceJob("beta",first.jobId!)?.skillPins);
      expect(workspaceJob("beta",failed.jobId!)?.skillPins?.[0]?.origin).toBe(`Chief shared guidance v${second.version}`);
      expect(workspaceJob("beta",first.jobId!)?.skillPins).toMatchObject([{name:"catalog-report-correction",viewed:true}]);
      clock.mockReturnValue(Date.now()+300001);
      mode="good";
      const fallback=await work("beta",true);
      expect(fallback.state).toBe("succeeded");
      expect(workspaceJob("beta",fallback.jobId!)?.skillPins).toEqual([]);
      expect(()=>command("share",{source:"alpha",version:candidate.version,target:"beta"})).toThrow();
      if(process.env.MAKO_C3_EVAL_OUTPUT){
        fs.writeFileSync(process.env.MAKO_C3_EVAL_OUTPUT,JSON.stringify({
          fixtureOnly:true,
          kind:"candidate-instruction-bound-fault-injection",
          baselineSkillVersion:`Chief shared guidance v${shared.version}`,
          candidateSkillVersion:`Chief shared guidance v${second.version}`,
          comparison:{
            baselinePromptMatched,
            candidatePromptMatched,
            baseline:{sampleCount:1,contractPasses:first.state==="succeeded"?1:0,elapsedMs:baselineElapsedMs,
              pinnedVersion:workspaceJob("beta",first.jobId!)?.skillPins?.[0]?.origin??null},
            candidate:{sampleCount:1,contractPasses:failed.state==="succeeded"?1:0,elapsedMs:candidateElapsedMs,
              failureCategory:"candidate-output-rejected",pinnedVersion:workspaceJob("beta",failed.jobId!)?.skillPins?.[0]?.origin??null},
          },
          rollback:{restoredBaselineVersion:restoredGuidance?.item.origin??null,
            futureJobVersion:workspaceJob("beta",futureJobId!)?.skillPins?.[0]?.origin??null,
            runningJobVersion:workspaceJob("beta",restored.jobId!)?.skillPins?.[0]?.origin??null},
          paidModelTrials:0,providerCostUsd:null,humanReviewSamples:0,
        }));
      }
    } finally { clock.mockRestore(); }
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    fs.rmSync(home,{recursive:true,force:true});
  }
});
