import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {reconcileVentures,venturePage} from "../commerce/ventures.js";
import {assessBusinessStaffingNeeds,latestStaffingLifecycle,latestStaffingLifecycles,readBusinessStaffingNeed,recordBusinessOperatingEvidence,staffingLifecycle} from "../commerce/team-staffing-assessment.js";

const now=Date.parse("2026-12-20T10:00:00Z");
let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"staff-life-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  reconcileVentures([{key:"method-1-plan-1-v1",name:"Retail",managerId:"retail",brief:"Offer",
    startedAt:now-1000,exposure:0,netCents:null,pending:true,completed:false,priority:1,evidence:"Offer"}],now);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
const business=()=> (venturePage().items as {id:string;managerId:string}[]).find(v=>v.managerId==="retail")!.id;
const need=(kind:"stock-tracking"|"technical-defect",reference:string)=>({
  kind,reference,revision:"r1",observedAt:now-500,dueAt:now+10000,reason:"Observed need",result:"Verified findings"
});
it("records one decision per need and preserves the evidence of withdrawn recommendations",()=>{
  const id=business();
  const facts={offer:{revision:"o1",description:"Stocked offer",fulfilment:"stock" as const},
    channels:[],commitments:[],access:[{name:"site",available:true,revision:"a1"}],
    needs:[need("stock-tracking","stock"),{...need("technical-defect","bug"),requiredAccess:["site"]}]};
  recordBusinessOperatingEvidence(id,"retail",0,facts,now);
  const first=assessBusinessStaffingNeeds(id,"retail",now);
  expect(first.map(a=>[a.evidence[0].reference,a.decision]).sort()).toEqual([["bug","hire"],["stock","hire"]]);
  expect(assessBusinessStaffingNeeds(id,"retail",now+1)).toEqual(first);
  recordBusinessOperatingEvidence(id,"retail",1,{...facts,access:[{name:"site",available:false,revision:"a2"}]},now+2);
  expect(readBusinessStaffingNeed(id,"retail","bug",now+2)).toBeUndefined();
  const next=assessBusinessStaffingNeeds(id,"retail",now+2);
  expect(next.find(a=>a.evidence[0].reference==="bug")).toMatchObject({decision:"blocked",missingPermissions:["site"]});
  expect(staffingLifecycle(id,"retail").at(-1)).toMatchObject({previous:expect.any(Array),current:next});
  expect(staffingLifecycle(id,"retail").at(-1)?.previous).toEqual(first);
  expect(staffingLifecycle(id,"retail").at(-1)).toMatchObject({
    previousEvidence:{access:[{name:"site",available:true}]},
    currentEvidence:{access:[{name:"site",available:false}]}
  });
});

it("[AQ-08] keeps repeated observations stable and rejects unapproved Manager writes",async()=>{
  const {recordAuthorizedStaffingEvidence}=await import("../commerce/authorized-staffing-evidence.js");
  const id=business();
  const facts={offer:{revision:"o1",description:"Stocked offer",fulfilment:"stock" as const},
    channels:[],commitments:[],access:[],needs:[need("stock-tracking","stock")]};
  expect(()=>recordAuthorizedStaffingEvidence(id,"other",0,facts,now)).toThrow("Current funded Manager required.");
  recordBusinessOperatingEvidence(id,"retail",0,facts,now);
  const first=assessBusinessStaffingNeeds(id,"retail",now);
  expect(recordBusinessOperatingEvidence(id,"retail",1,{...facts,
    needs:facts.needs.map(n=>({...n,observedAt:now+1}))},now+1)).toBe(1);
  expect(assessBusinessStaffingNeeds(id,"retail",now+1)).toEqual(first);
  expect(staffingLifecycle(id,"retail")).toHaveLength(1);
});

it("returns the same scoped lifecycle in a fleet read and rejects mismatched Managers",()=>{
  const id=business();
  const scopes=[{businessId:id,managerId:"retail"}];
  expect(latestStaffingLifecycles(scopes)).toEqual([latestStaffingLifecycle(id,"retail")]);
  assessBusinessStaffingNeeds(id,"retail",now);
  expect(latestStaffingLifecycles(scopes)).toEqual([latestStaffingLifecycle(id,"retail")]);
  expect(()=>latestStaffingLifecycles([{businessId:id,managerId:"other"}])).toThrow("Manager scope denied");
});
