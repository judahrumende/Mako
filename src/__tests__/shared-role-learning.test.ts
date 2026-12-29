import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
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
import { roleLearningList, roleLearningReview, catalogLearningProcedure } from "../skills/role-learning.js";
import { fixtureRoleLearningProof, saveFixtureRoleLearningEvaluation } from "./fixtures/role-learning-evaluation-proof.js";
import { sharedLearningCommand } from "../skills/shared-learning.js";

it("shares only validated guidance, retains Job pins and restores the previous version after a regression", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mako-shared-learning-"));
  vi.stubEnv("ARCHIPELAGO_HOME", home);
  vi.stubEnv("ARCHIPELAGO_ALLOW_PAID", "1");
  let mode: "good" | "bad" | "reuse" | "chief" = "good";
  let turns = 0;
  let chiefVersion=0;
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
    const calls = mode === "chief" ? [action("share_role_guidance",{action:"share",source:"alpha",target:"beta",version:chiefVersion,recipe:0})]
      : mode === "bad"
      ? [action("write_file",{path:"supplier-price-changes.json",content:"[]"})]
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
      const candidateDigest=createHash("sha256").update(catalogLearningProcedure).digest("hex");
      const alphaDb=createDatabase(stateFile(dirs.alpha!));
      try { saveFixtureRoleLearningEvaluation(alphaDb.raw,candidate.version,fixtureRoleLearningProof(candidateDigest,"none")); }
      finally { alphaDb.close(); }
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
      const first=await work("beta",true);
      expect(first.state).toBe("succeeded");
      expect(workspaceJob("beta",first.jobId!)?.skillPins).toMatchObject([{name:"catalog-report-correction",viewed:true}]);
      const second=command("share",{source:"alpha",version:candidate.version,target:"beta",recipe:1}) as {version:number};
      expect(second.version).not.toBe(shared.version);
      mode="bad";
      clock.mockReturnValue(Date.now()+300001);
      const failed=await work("beta",true);
      expect(failed.state).toBe("needs_review");
      const listed=command("list") as {versions:{version:number;outcomes:{verified:number}[]}[]};
      expect(listed.versions.find(v=>v.version===second.version)?.outcomes).toMatchObject([{verified:0}]);
      expect(command("rollback",{target:"beta",version:second.version})).toMatchObject({restored:shared.version});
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
    } finally { clock.mockRestore(); }
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    fs.rmSync(home,{recursive:true,force:true});
  }
});
