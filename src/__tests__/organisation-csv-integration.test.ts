import {expect,it,vi} from "vitest";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const shared=vi.hoisted(()=>({active:true}));
vi.mock("../commerce/global-refresh.js",()=>({publicResearchActive:()=>shared.active}));
vi.mock("../commerce/customer-finder.js",()=>({finderAssignment:()=>({status:"active"})}));
vi.mock("../commerce/commercial-mandate.js",()=>({commercialEnabled:()=>true}));
import {importOrganisationCsv} from "../commerce/organisation-csv.js";
import {organisationStore,withdrawOrganisations} from "../commerce/organisation-index.js";

it("imports in bounded batches with replay, isolated scopes and scoped withdrawal",async()=>{
  const home=mkdtempSync(join(tmpdir(),"org-csv-integration-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{
    const path=join(home,"companies.csv");
    const data=Array.from({length:501},(_,i)=>String(i+1).padStart(8,"0")+",Example "+i+",Active");
    writeFileSync(path,"CompanyNumber,CompanyName,CompanyStatus\n"+data.join("\n"));
    const mapping={kind:"companies-house",businessId:"one",permission:"Free company data",confirmed:true};
    expect(await importOrganisationCsv(path,mapping)).toMatchObject({read:501,accepted:501,changed:501,nextOffset:501});
    expect(await importOrganisationCsv(path,mapping)).toMatchObject({accepted:501,changed:0});
    expect(await importOrganisationCsv(path,{...mapping,businessId:"two"},{skip:500,limit:1}))
      .toMatchObject({accepted:1,changed:1,nextOffset:501});
    shared.active=false;
    await expect(importOrganisationCsv(path,{...mapping,sharedPublic:true})).rejects.toThrow("Shared public research");
    shared.active=true;
    expect(await importOrganisationCsv(path,{...mapping,sharedPublic:true})).toMatchObject({accepted:501,changed:501});
    expect(await importOrganisationCsv(path,{...mapping,sharedPublic:true})).toMatchObject({accepted:501,changed:0});
    expect(organisationStore(false,db=>db.prepare("SELECT count(*) FROM organisations WHERE scope='' AND feed='companies-house:free'").pluck().get())).toBe(501);
    expect(withdrawOrganisations("companies-house","one")).toBe(501);
    expect(organisationStore(false,db=>db.prepare("SELECT count(*) FROM organisations WHERE scope='two'").pluck().get())).toBe(1);
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("restricts shared imports to the Companies House free feed",async()=>{
  const {validateOrganisationMapping,companiesHousePublicFeed}=await import("../commerce/organisation-csv.js");
  expect(()=>validateOrganisationMapping({kind:"register",feed:"register:test",businessId:"one",permission:"permission",
    confirmed:true,sharedPublic:true})).toThrow("restricted");
  expect(()=>validateOrganisationMapping({kind:"companies-house",businessId:"one",permission:"permission",
    confirmed:true,sharedPublic:true,feed:"procurement:world"})).toThrow("restricted");
  expect(()=>validateOrganisationMapping({kind:"companies-house",businessId:"one",permission:"permission",
    confirmed:true,feed:companiesHousePublicFeed})).toThrow("reserved");
});
