import {expect,it,vi} from "vitest";
import {organisationCsvRows,organisationFromCsv,validateOrganisationMapping,importOrganisationCsv} from "../commerce/organisation-csv.js";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

vi.mock("../commerce/global-refresh.js",()=>({publicResearchActive:()=>false}));
const mapping={kind:"register" as const,feed:"register:ca",businessId:"b",permission:"Public register licence",confirmed:true,
  columns:{key:"id",name:"name",country:"country",url:"url",sector:"sector"},allowedHost:"registry.example.org"};
it("reads CSV across chunks including quoted newlines and escaped quotes",async()=>{
  async function* chunks(){yield Buffer.from('\uFEFFid,name\r');yield Buffer.from('\n1,"A, ""B');yield Buffer.from('""\nC"\r\n2,Next\n');}
  const rows=[];for await(const row of organisationCsvRows(chunks()))rows.push(row);
  expect(rows).toEqual([["id","name"],["1",'A, "B"\nC'],["2","Next"]]);
  async function* broken(){yield '"unterminated';}
  await expect(async()=>{for await(const _ of organisationCsvRows(broken())){}}).rejects.toThrow("Unterminated");
});
it("[AQ-02] maps only live companies and explicitly permitted organisation URLs",()=>{
  const ch=validateOrganisationMapping({kind:"companies-house",businessId:"b",permission:"Free data",confirmed:true});
  expect(organisationFromCsv(["CompanyNumber","CompanyName","CompanyStatus","SICCode1"],["01234567","Example Ltd","Active","63110"],ch))
    .toMatchObject({key:"01234567",name:"Example Ltd",country:"GB",sector:"63110",url:"https://find-and-update.company-information.service.gov.uk/company/01234567"});
  expect(organisationFromCsv(["CompanyNumber","CompanyName","CompanyStatus"],["01234567","Example","Dissolved"],ch)).toBeUndefined();
  const m=validateOrganisationMapping(mapping),header=["id","name","country","url","sector"];
  expect(organisationFromCsv(header,["1","Example","CA","https://registry.example.org/1","Retail"],m)).toMatchObject({country:"CA",sector:"Retail"});
  expect(organisationFromCsv(header,["1","Example","CA","https://other.example.org/1","Retail"],m)).toBeUndefined();
  expect(organisationFromCsv(header,["1","Example","CA","https://registry.example.org/1?email=secret","Retail"],m)).toBeUndefined();
  expect(()=>validateOrganisationMapping({...mapping,confirmed:false})).toThrow();
});
it("refuses a disabled commercial operation before reading files",async()=>{
  const home=mkdtempSync(join(tmpdir(),"org-csv-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  try{await expect(importOrganisationCsv(join(home,"missing.csv"),mapping)).rejects.toThrow("active funded Finder");}
  finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
