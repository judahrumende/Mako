import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {globalFetchers,refreshGlobalDiscovery} from "../commerce/global-refresh.js";
import type {GlobalNotice} from "../commerce/global-notice.js";
import {organisationStore,upsertOrganisations} from "../commerce/organisation-index.js";
import {publicSourceHistory} from "../commerce/shared-discovery.js";

// Only the activation gate is replaced. Publication, history and the buyer index are real.
vi.mock("../commerce/commercial-mandate.js",async original=>({...await original<typeof import("../commerce/commercial-mandate.js")>(),
  commercialEnabled:()=>true,operationStore:()=>["business"]}));
vi.mock("../commerce/global-source.js",()=>({globalBindings:()=>"automatic",resolveProfiles:()=>new Map([["business",{}]])}));
vi.mock("../commerce/customer-finder.js",()=>({finderAssignmentsBatch:()=>new Map([["business",{status:"active"}]])}));

const day=86400000;
const buyers=()=>organisationStore(false,db=>db.prepare<[],{externalKey:string;name:string;url:string;permission:string;lastSeen:number}>(
  "SELECT externalKey,name,url,permission,lastSeen FROM organisations WHERE feed='procurement:world' ORDER BY externalKey").all());

it("indexes buyers only from open or renewed notices and keeps history and earlier permissions",async()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-refresh-buyers-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("External reads are disabled.");}));
  try{
    const now=Date.now();
    const notice=(id:string,changes:Partial<GlobalNotice>={}):GlobalNotice=>({id,buyerId:"buyer-"+id,buyer:"Buyer "+id,
      country:"AU",title:"CSV cleanup",url:"https://projects.worldbank.org/notices/"+id,
      published:now-1000,deadline:now+day,...changes});
    upsertOrganisations("procurement:world",[{key:"buyer-withdrawn",name:"Earlier buyer",country:"AU",
      url:"https://projects.worldbank.org/notices/earlier",published:now-2*day}],"","Earlier recorded permission.");
    const earlier=buyers();
    vi.spyOn(globalFetchers,"world").mockResolvedValue([
      notice("open"),
      notice("renewed",{status:"renewed",published:now-2000,renewedAt:now-1000}),
      notice("withdrawn",{status:"withdrawn"}),
      notice("expired",{deadline:now-1}),
      // A newer withdrawn notice must not displace the same buyer's open one.
      notice("older-open",{buyerId:"buyer-shared",published:now-5000}),
      notice("newer-withdrawn",{buyerId:"buyer-shared",status:"withdrawn"}),
    ]);
    for(const feed of ["europe","americas","canada","brazil","france","poland","ukraine"] as const)
      vi.spyOn(globalFetchers,feed).mockResolvedValue([]);

    await refreshGlobalDiscovery(new AbortController().signal);

    expect(buyers().map(row=>row.externalKey)).toEqual(["buyer-open","buyer-renewed","buyer-shared","buyer-withdrawn"]);
    expect(buyers().find(row=>row.externalKey==="buyer-shared")?.url).toBe("https://projects.worldbank.org/notices/older-open");
    expect(buyers().find(row=>row.externalKey==="buyer-withdrawn")).toEqual(earlier[0]);
    expect(publicSourceHistory("world","withdrawn").currentState).toBe("withdrawn");
    expect(publicSourceHistory("world","expired").currentState).toBe("expired");
  }finally{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});
