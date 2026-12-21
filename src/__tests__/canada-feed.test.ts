import {afterEach,describe,expect,it,vi} from "vitest";
import {fetchCanada,parseCanadaNotices} from "../commerce/canada-feed.js";

const header=["title-titre-eng","referenceNumber-numeroReference","publicationDate-datePublication",
  "tenderClosingDate-appelOffresDateCloture","tenderStatus-appelOffresStatut-eng",
  "contractingEntityName-nomEntitContractante-eng","noticeURL-URLavis-eng","contactInfoEmail-informationsContactCourriel"];
const url="https://www.merx.com/public/solicitations/3776296409/abstract?language=EN";
const row=['A "quoted", multi\nline request',"MX-443841357513","2026-12-19","2026-12-21T10:00:00","Open","Public Works",url,"private@example.ca"];
const csv=(rows:string[][])=>[header,...rows].map(r=>r.map(v=>'"'+v.replace(/"/g,'""')+'"').join(",")).join("\r\n");
const now=Date.parse("2026-12-20T12:00:00Z");
afterEach(()=>vi.unstubAllGlobals());
describe("CanadaBuys public notices",()=>{
  it("parses multiline quoted CSV and drops contact columns",()=>{
    const rows=parseCanadaNotices(csv([row,row]),now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id:"ca-canadabuys:MX-443841357513",country:"CA",buyer:"Public Works",
      title:'A "quoted", multi line request',url,deadline:Date.parse("2026-12-21T15:00:00Z")});
    expect(rows[0].buyerId).toMatch(/^ca-buyer-name:[a-f0-9]{64}$/);
    expect(JSON.stringify(rows)).not.toContain("private@example.ca");
  });
  it("rejects closed, expired and untrusted URLs",()=>{
    const changed=(index:number,value:string)=>row.map((v,i)=>i===index?value:v);
    expect(parseCanadaNotices(csv([changed(4,"Closed"),changed(3,"2026-12-18T10:00:00"),
      changed(6,"https://evil.example/public/solicitations/3776296409/abstract?language=EN")]),now)).toEqual([]);
    expect(()=>parseCanadaNotices("bad,header",now)).toThrow("Invalid CanadaBuys header");
    expect(()=>parseCanadaNotices('"unterminated',now)).toThrow();
  });
  it("accepts the observed Ariba notice links",()=>{
    const links=["https://portal.us.bn.cloud.ariba.com/dashboard/public/appext/comsapsbncdiscoveryui#/RfxEvent/preview/16583696?anId=ANONYMOUS",
      "https://discovery.ariba.com/rfx/19419533?extsite=MTk0MTk1MzNfQU4wMTQ4NDA1MDk5Mg=="];
    for(const link of links)expect(parseCanadaNotices(csv([row.map((v,i)=>i===6?link:v)]),now)[0]?.url).toBe(link);
  });
  it("fails closed on source errors and excessive response sizes",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("unavailable",{status:503})));
    await expect(fetchCanada(AbortSignal.timeout(1000))).rejects.toThrow("HTTP 503");
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("x",{headers:{"content-length":"17000000"}})));
    await expect(fetchCanada(AbortSignal.timeout(1000))).rejects.toThrow("too large");
  });
});
