import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect,vi} from "vitest";
import {upsertOrganisations,organisationStore,type OrganisationRow} from "../commerce/organisation-index.js";

it("separates baselines, added roles, removals, date rollback, renewed requests and empty boards",()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-org-delta-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const row={key:"board",name:"Buyer",country:"FR",url:"https://example.org/positions"};
    const put=(fields:Partial<OrganisationRow>)=>upsertOrganisations("board",[{...row,...fields}],"a","Scoped sample");
    const matching=()=>organisationStore(false,db=>db.prepare("SELECT offer FROM org_events WHERE active=1 AND offer IS NOT NULL").pluck().all());
    const jobs=(roles:string)=>put({event:"hiring",detail:"Public job titles: "+roles});
    jobs("Accounting | CSV cleanup");
    jobs("CSV cleanup");
    expect(matching()).toEqual([]);
    jobs("(none)");
    jobs("CSV cleanup");
    expect(matching()).toEqual(["csv-cleanup"]);
    expect(jobs("CSV cleanup").changed).toBe(0);
    const now=Date.now(),ad={event:"website" as const,detail:"We need CSV cleanup.",published:now-1000};
    put(ad);
    expect(put({...ad,detail:"Earlier version",published:now-2000}).changed).toBe(0);
    expect(matching()).toEqual(["csv-cleanup"]);
    const revised={...ad,url:"https://example.org/different"};
    put(revised);
    expect(matching()).toEqual([]);
    put({...revised,published:now});
    expect(matching()).toEqual(["csv-cleanup"]);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
