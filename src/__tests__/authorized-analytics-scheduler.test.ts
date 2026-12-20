import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

vi.mock("../commerce/commercial-mandate.js",async original=>({
  ...await original<typeof import("../commerce/commercial-mandate.js")>(),commercialEnabled:()=>true
}));
vi.mock("../commerce/customer-finder.js",()=>({
  finderAssignment:()=>({...authority}),
  finderAssignmentsBatch:()=>new Map([["business-a",{...authority}]])
}));
const authority=vi.hoisted(()=>({id:"original",managerId:"manager",status:"active"}));
const imports=vi.hoisted(()=>vi.fn());
vi.mock("../commerce/channel-evidence.js",()=>({importChannelEvidence:imports}));
import {refreshAuthorizedAnalytics} from "../commerce/authorized-analytics-scheduler.js";

const homes:string[]=[];
function setup(){
  const home=mkdtempSync(join(tmpdir(),"analytics-scheduler-"));homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const connection={id:"connection-a",businessId:"business-a",enabled:true,kind:"search-console",
    property:"https://example.org/",permission:"Owner approved",expiresAt:Date.now()+86400000,token:"private-token"};
  const file=join(home,"analytics-connections.json");
  const write=(value:unknown)=>writeFileSync(file,JSON.stringify(value),{mode:0o600});
  return {connection,file,write};
}
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllEnvs();imports.mockReset();authority.id="original";authority.status="active";
  for(const h of homes.splice(0))rmSync(h,{recursive:true,force:true});
});
it("does nothing without an explicit private, enabled and unexpired connection",async()=>{
  const {connection,file,write}=setup();
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({rows:[]}));
  const run=()=>refreshAuthorizedAnalytics(new AbortController().signal);
  await run();
  write([{...connection,enabled:false},{...connection,id:"expired",expiresAt:Date.now()-1}]);
  await run();
  write([connection]);chmodSync(file,0o644);await run();
  expect(fetcher).not.toHaveBeenCalled();
});
it("imports scoped aggregates once and retries failures after the backoff",async()=>{
  const {connection,write}=setup();write([connection]);
  const fetcher=vi.spyOn(globalThis,"fetch")
    .mockResolvedValueOnce(new Response("secret",{status:503}))
    .mockResolvedValueOnce(Response.json({rows:[{keys:["CSV cleanup"],clicks:3,impressions:20}]}));
  const now=Date.now();
  await refreshAuthorizedAnalytics(new AbortController().signal,now);
  await refreshAuthorizedAnalytics(new AbortController().signal,now+1000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await refreshAuthorizedAnalytics(new AbortController().signal,now+3600001);
  expect(imports).toHaveBeenCalledTimes(1);
  expect(imports.mock.calls[0][0]).toMatchObject({businessId:"business-a",channel:"search",confirmed:true,
    records:[{strength:"aggregate",buyerId:""}]});
  await refreshAuthorizedAnalytics(new AbortController().signal,now+3600002);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("discards responses when consent is revoked during the request",async()=>{
  const {connection,write}=setup();write([connection]);
  vi.spyOn(globalThis,"fetch").mockImplementation(async()=>{
    write([{...connection,enabled:false}]);
    return Response.json({rows:[{keys:["CSV cleanup"],clicks:1,impressions:2}]});
  });
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(imports).not.toHaveBeenCalled();
});

it("drains beyond a full batch without treating token renewal as new scope",async()=>{
  const {connection,write}=setup();
  const entries=Array.from({length:25},(_,i)=>({...connection,id:"search-"+i,property:"https://example.org/"+i+"/"}));
  write(entries);
  let concurrent=0,peak=0;
  const fetcher=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>{
    peak=Math.max(peak,++concurrent);
    await Promise.resolve();
    concurrent--;
    return Response.json({rows:[]});
  });
  const signal=new AbortController().signal;
  await refreshAuthorizedAnalytics(signal);
  expect(fetcher).toHaveBeenCalledTimes(24);
  expect(peak).toBe(3);
  write(entries.map(c=>({...c,token:"renewed-token",expiresAt:c.expiresAt+3600000})));
  await refreshAuthorizedAnalytics(signal);
  expect(fetcher).toHaveBeenCalledTimes(25);
  expect(new Set(fetcher.mock.calls.map(([url])=>String(url))).size).toBe(25);
});
it("blocks paused Finders and discards a read on Finder replacement",async()=>{
  const {connection,write}=setup();write([connection]);
  const fetcher=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>{
    authority.id="replacement";
    return Response.json({rows:[{keys:["CSV cleanup"],clicks:1,impressions:2}]});
  });
  authority.status="paused";
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(fetcher).not.toHaveBeenCalled();
  authority.status="active";
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(imports).not.toHaveBeenCalled();
});
