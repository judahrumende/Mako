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
  const entries=Array.from({length:61},(_,i)=>({...connection,id:"search-"+i,property:"https://example.org/"+i+"/"}));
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
  expect(fetcher).toHaveBeenCalledTimes(60);
  expect(peak).toBe(3);
  write(entries.map(c=>({...c,token:"renewed-token",expiresAt:c.expiresAt+3600000})));
  await refreshAuthorizedAnalytics(signal);
  expect(fetcher).toHaveBeenCalledTimes(61);
  expect(new Set(fetcher.mock.calls.map(([url])=>String(url))).size).toBe(61);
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

it("retains only authorised organic landing paths without visitor detail",async()=>{
  const {connection,write}=setup();
  write([{...connection,kind:"ga4-organic",propertyId:"123456",paths:["/services/csv-cleanup"]}]);
  const item=(path:string)=>({dimensionValues:[{value:"example.org"},{value:path},{value:"Organic Search"}],metricValues:[{value:"22"}]});
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    dimensionHeaders:["hostName","landingPage","sessionDefaultChannelGroup"].map(name=>({name})),metricHeaders:[{name:"sessions"}],
    rows:[item("/services/csv-cleanup"),item("/services/csv-cleanup?name=private"),item("/other")]}));
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(String(fetcher.mock.calls[0][0])).toBe("https://analyticsdata.googleapis.com/v1beta/properties/123456:runReport");
  expect(imports.mock.calls[0][0]).toMatchObject({channel:"search",records:[{strength:"aggregate",buyerId:"",url:"https://example.org/services/csv-cleanup"}]});
});
it("checks Etsy account and listing identity on each read",async()=>{
  const {connection,write}=setup();
  const session=await import("../commerce/etsy-session.js");
  vi.spyOn(session,"etsySession").mockReturnValue({shopId:11,userId:22,accessToken:"access",keystring:"app",sharedSecret:"secret",
    refreshToken:"unused",expiresAt:Date.now()+3600000,redirectUri:"https://example.org/"});
  const {token,...base}=connection;
  const shop={...base,kind:"etsy-listings",shopId:11,userId:22,listingIds:[33]};
  write([shop]);
  const row={shop_id:11,user_id:22,listing_id:33,title:"CSV cleanup",views:12,num_favorers:4,state:"active"};
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({...row,shop_id:99})).mockResolvedValueOnce(Response.json(row));
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(imports).not.toHaveBeenCalled();
  write([{...shop,id:"new-connection"}]);
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(imports.mock.calls[0][0]).toMatchObject({channel:"ecommerce",records:[{strength:"aggregate",buyerId:"",url:"https://www.etsy.com/listing/33"}]});
});

it("loads all 12,000 approved connections and caps each wave without exposing tokens",async()=>{
  const {connection,write}=setup();
  const {analyticsReadiness}=await import("../commerce/authorized-analytics-scheduler.js");
  write(Array.from({length:12000},(_,i)=>({...connection,id:"connection-"+i,businessId:i<60?"business-a":"other"})));
  const f=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>Response.json({rows:[]}));
  await refreshAuthorizedAnalytics(new AbortController().signal);
  expect(f).toHaveBeenCalledTimes(60);
  const other=analyticsReadiness("other",Date.now());
  expect(other).toHaveLength(11940);
  expect(JSON.stringify(other)).not.toContain("private-token");
},20000);
