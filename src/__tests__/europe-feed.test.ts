import {expect,it,vi} from "vitest";
import {fetchEurope,parseEuropeNotices} from "../commerce/europe-feed.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const notice={
  "publication-number":"123456-2026","publication-date":"2026-12-18+01:00",
  "notice-type":"cn-standard","buyer-identifier":["12345"],"buyer-country":["FRA"],
  "buyer-name":{fra:["Ville de Lyon"]},"notice-title":{eng:"CSV cleanup services"},
  "deadline-receipt-tender-date-lot":["2027-01-20+01:00"]
};
it("retains only open notices with an unambiguous buyer and official link",()=>{
  const rows=parseEuropeNotices({notices:[notice,notice,
    {...notice,"publication-number":"123457-2026","deadline-receipt-tender-date-lot":["2026-12-19+01:00"]},
    {...notice,"publication-number":"123458-2026","buyer-identifier":["12345","45678"]},
    {...notice,"publication-number":"123459-2026","notice-type":"can-standard"},
    {...notice,"publication-number":"https://evil.example/"}
  ]},now);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({id:"ted:123456-2026",buyerId:"ted:FRA:12345",country:"FR",
    buyer:"Ville de Lyon",title:"CSV cleanup services",url:"https://ted.europa.eu/en/notice/-/detail/123456-2026"});
  expect(rows[0].deadline).toBe(Date.parse("2027-01-19T23:00:00Z"));
});
it("rejects incomplete responses and ambiguous buyer names",()=>{
  expect(()=>parseEuropeNotices({notices:[],timedOut:true},now)).toThrow();
  expect(parseEuropeNotices({notices:[{...notice,"buyer-name":{fra:["A","B"]}}]},now)).toEqual([]);
});
it("uses a bounded public search and handles failed HTTP responses",async()=>{
  const spy=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({notices:[notice]}))
    .mockResolvedValueOnce(new Response("",{status:503}));
  try{
    await fetchEurope(AbortSignal.timeout(1000));
    const [url,options]=spy.mock.calls[0];
    expect(url).toBe("https://api.ted.europa.eu/v3/notices/search");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(String(options?.body))).toMatchObject({limit:250,page:1,scope:"ACTIVE",paginationMode:"PAGE_NUMBER"});
    await expect(fetchEurope(AbortSignal.timeout(1000))).rejects.toThrow("503");
  }finally{spy.mockRestore();}
});

it("caps pagination and deduplicates publication numbers",async()=>{
  vi.useFakeTimers();
  const spy=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>Response.json({
    notices:Array.from({length:250},()=>notice),totalNoticeCount:10000
  }));
  try{
    const pending=fetchEurope(new AbortController().signal);
    await vi.runAllTimersAsync();
    expect(await pending).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(20);
    expect(JSON.parse(String(spy.mock.calls[19][1]?.body)).page).toBe(20);
  }finally{spy.mockRestore();vi.useRealTimers();}
});
