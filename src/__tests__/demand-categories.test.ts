import {describe,expect,it} from "vitest";
import {demandCategory} from "../commerce/demand-categories.js";

describe("demand categories",()=>{
  it.each([
    ["RFSA - Translation Services","document-translation"],
    ["Prestation de traduction de documents","document-translation"],
    ["Uslugi tlumaczeniowe","document-translation"],
    ["Послуги перекладу документів","document-translation"],
    ["Prestation d'impression de brochures","print-production"],
    ["Office cleaning services","office-cleaning"],
    ["France – Entretien des espaces verts","grounds-maintenance"],
    ["Manutenção de áreas verdes","grounds-maintenance"]
  ])("recognises a specific service %s",(title,id)=>{
    expect(demandCategory(title)?.id).toBe(id);
  });
  it.each([
    "Construction work","Software development","Cleaning services",
    "Certified translation services","Medical translation services",
    "Office cleaning services and printing services","Award notice: printing services",
    "No longer required: document translation","Security services","Printing services, warehousing and distribution services","Managed printing services",""
  ])("leaves vague, regulated or ambiguous titles unclassified %s",title=>{
    expect(demandCategory(title)).toBeUndefined();
  });
});

it("counts transitive name and ID aliases once regardless of order",async()=>{
  const {buildDemandPlans}=await import("../commerce/demand-businesses.js");
  const row=(buyerId:string,buyer:string,id:string)=>({buyerId,buyer,id,country:"CA",feed:"canada" as const,
    offer:"csv-cleanup",title:"CSV cleanup",url:"https://www.merx.com/"+id,published:1,observed:1,deadline:1000});
  const aliases=[row("1","Acme","a"),row("2","A.C.M.E.","b"),row("2","Other label","c")];
  for(const rows of [aliases,[...aliases].reverse(),[aliases[0],aliases[2],aliases[1]]]){
    expect(buildDemandPlans(rows,["csv-cleanup"])).toEqual([]);
    expect(buildDemandPlans([...rows,row("3","New Buyer","d")],[])).toMatchObject([{candidateBuyers:2,state:"approval-needed"}]);
  }
});
