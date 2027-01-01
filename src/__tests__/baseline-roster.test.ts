import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect,vi} from "vitest";
import {reconcileVentures} from "../commerce/ventures.js";
import {reconcileCustomerFinders} from "../commerce/customer-finder.js";
import {baselineRoster,reconcileBaselineTeams,setBaselinePaused} from "../commerce/baseline-roster.js";

const gate=vi.hoisted(()=>({enabled:true,funded:true,paused:false,eligible:new Set(["mira","sol"])}));
vi.mock("../commerce/commercial-mandate.js",async orig=>({...await orig<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>gate.enabled}));
vi.mock("../commerce/team-dispatch.js",()=>({
  teamRoster:()=>["mira","sol"].map((managerId,i)=>({businessId:'method-'+(i+1)+'-plan-1-v1',managerId,agentIds:[]})).filter(t=>gate.eligible.has(t.managerId)),
  withCommercialJobs:()=>true,
  businessWorkMember:()=>false,
  businessWorkScope:()=>({id:"",key:"",active:false}),
  commercialJobAllowed:()=>false,
  dispatchTeams:()=>({teams:[],queued:[],blocked:[]}),
}));
vi.mock("../commerce/growth-service.js",async orig=>({...await orig<typeof import("../commerce/growth-service.js")>(),growthWorkerActive:()=>gate.funded}));
vi.mock("../local-config.js",async orig=>({...await orig<typeof import("../local-config.js")>(),loadAgent:()=>({providerMode:"openai",monthlyLimitNanos:1000,unattended:{maxRequestNanos:100}})}));

it("reconciles stable baseline identities for funded operating teams without paid jobs",()=>{
  const home=mkdtempSync(join(tmpdir(),"baseline-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const now=Date.now();
  const input=(managerId:string,method:number)=>({key:'method-'+method+'-plan-1-v1',name:managerId,brief:"Offer",
    managerId,startedAt:now-1000,exposure:0,netCents:null,pending:false,completed:false,priority:1,evidence:"Funded"});
  try{
    reconcileVentures([input("mira",1),input("sol",2)],now);
    reconcileCustomerFinders();
    const first=reconcileBaselineTeams(now);
    expect(first).toHaveLength(12);
    expect(first.filter(r=>r.managerId==="mira").map(r=>r.role).sort()).toEqual([
      "customer-finder","sales-assistant","delivery-coordinator","money-monitor","customer-care","offer-analyst"
    ].sort());
    expect(new Set(first.map(r=>r.assignmentId)).size).toBe(12);
    expect(reconcileBaselineTeams(now+1).map(r=>r.assignmentId)).toEqual(first.map(r=>r.assignmentId));
    setBaselinePaused(first[0].businessId,first[0].role,true);
    expect(baselineRoster(first[0].businessId).find(r=>r.role===first[0].role)?.status).toBe("paused");
    gate.funded=false;
    expect(baselineRoster().every(r=>r.status==="unfunded"||r.status==="paused")).toBe(true);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
