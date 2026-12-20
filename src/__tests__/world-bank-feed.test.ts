import {afterEach,expect,it,vi} from "vitest";
import {fetchWorldBank,parseWorldBank} from "../commerce/world-bank-feed.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const record={
  id:"OP00487910",notice_type:"Request for Expression of Interest",notice_status:"Published",
  noticedate:"16-Dec-2026",project_ctry_name:"Tajikistan",
  contact_organization:"Project Management Group for Energy Facilities Construction",
  bid_description:"Financial management specialist",submission_deadline_date:"2027-01-04T00:00:00Z",
  submission_deadline_time:"17:00",contact_email:"private@example.org",contact_name:"Private Person",
  notice_text:"Private contact information"
};
afterEach(()=>vi.unstubAllGlobals());

it("retains only published, future, organisational notices and drops contact data",()=>{
  const result=parseWorldBank({procnotices:[record,
    {...record,id:"OP00487911",notice_type:"Contract Award"},
    {...record,id:"OP00487912",notice_status:"Cancelled"},
    {...record,id:"OP00487913",contact_organization:"Jane Smith"},
    {...record,id:"OP00487914",submission_deadline_date:"2026-12-20T00:00:00Z"},
    {...record,id:"OP00487915",project_ctry_name:"Eastern and Southern Africa"},
    {...record,id:"../bad"}
  ]},now);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({id:"wb:OP00487910",country:"TJ",
    url:"https://projects.worldbank.org/en/projects-operations/procurement-detail/OP00487910",
    published:Date.parse("2026-12-16T00:00:00Z"),deadline:Date.parse("2027-01-04T03:00:00Z")});
  expect(JSON.stringify(result)).not.toMatch(/private@example|Private Person|Private contact/);
});

it("fetches bounded pages for both open notice types and fails on a bad response",async()=>{
  const fetch=vi.fn(async()=>Response.json({procnotices:[record]}));
  vi.stubGlobal("fetch",fetch);
  const result=await fetchWorldBank(new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(result.length).toBeLessThanOrEqual(1);
  expect(new URL(String(fetch.mock.calls[0][0])).searchParams.get("rows")).toBe("500");
  fetch.mockImplementation(async()=>new Response("unavailable",{status:503}));
  await expect(fetchWorldBank(new AbortController().signal)).rejects.toThrow("503");
});

it("rejects malformed responses",()=>{
  expect(()=>parseWorldBank({error:"bad"},now)).toThrow("Invalid World Bank response");
});

it("paginates bounded results and deduplicates notices across pages",async()=>{
  const fetch=vi.fn(async()=>Response.json({total:1000,procnotices:Array(500).fill(record)}));
  vi.stubGlobal("fetch",fetch);
  const result=await fetchWorldBank(new AbortController().signal);
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(result).toHaveLength(1);
  const offsets=fetch.mock.calls.map(([url])=>new URL(String(url)).searchParams.get("os"));
  expect(offsets).toEqual(["0","500","0","500","0","500"]);
});
