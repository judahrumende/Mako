import {describe,expect,it,vi} from "vitest";
import {searchConsoleResearch,ebayTrafficResearch} from "../commerce/authorized-analytics.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const common={start:"2026-12-10",end:"2026-12-18",token:"test-token"};
describe("authorised analytics",()=>{
  it("queries a URL-prefix property and records aggregate search demand",async()=>{
    const fetcher=vi.fn(async()=>Response.json({rows:[{keys:["CSV cleanup"],clicks:4,impressions:90},
      {keys:["email@example.org"],clicks:1,impressions:2}]}));
    const rows=await searchConsoleResearch({...common,property:"https://example.org/"},fetcher as typeof fetch,now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({channel:"search",strength:"aggregate",buyerId:"",buyer:"",title:"CSV cleanup"});
    const [url,options]=fetcher.mock.calls[0] as unknown as [URL,RequestInit];
    expect(url.hostname).toBe("www.googleapis.com");
    expect(options).toMatchObject({method:"POST",redirect:"error",headers:{Authorization:"Bearer test-token"}});
    expect(JSON.parse(String(options.body))).toMatchObject({dimensions:["query"],dataState:"final"});
  });
  it("reads only configured eBay listing metrics and preserves anonymous status",async()=>{
    const fetcher=vi.fn(async()=>Response.json({header:{dimensionKeys:[{key:"LISTING"}],
      metrics:[{key:"LISTING_IMPRESSION_SEARCH_RESULTS_PAGE"},{key:"LISTING_VIEWS_TOTAL"}]},
      records:[{dimensionValues:[{value:"123456789",applicable:true}],
        metricValues:[{value:40,applicable:true},{value:3,applicable:true}]},
        {dimensionValues:[{value:"999999999",applicable:true}],metricValues:[{value:10,applicable:true},{value:1,applicable:true}]}]}));
    const rows=await ebayTrafficResearch({...common,listings:[{id:"123456789",title:"CSV cleanup"}]},fetcher as typeof fetch,now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({channel:"ecommerce",strength:"aggregate",buyerId:"",url:"https://www.ebay.com/itm/123456789"});
    const [url]=fetcher.mock.calls[0] as unknown as [URL];
    expect(url.searchParams.get("filter")).toContain("listing_ids:{123456789}");
  });
  it("rejects invalid dates, missing tokens and HTTP errors without exposing credentials",async()=>{
    const fetcher=vi.fn(async()=>new Response("secret",{status:403}));
    await expect(searchConsoleResearch({...common,token:"",property:"https://example.org/"},fetcher as typeof fetch,now)).rejects.toThrow("token");
    await expect(searchConsoleResearch({...common,start:"2026-02-30",property:"https://example.org/"},fetcher as typeof fetch,now)).rejects.toThrow("date");
    await expect(searchConsoleResearch({...common,property:"https://example.org/"},fetcher as typeof fetch,now)).rejects.toThrow("HTTP 403");
  });
});
