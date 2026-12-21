import {expect,it,vi,afterEach} from "vitest";
import {fetchUkraine,polishNotices,ukrainianNotice} from "../commerce/eastern-feed.js";
afterEach(()=>{vi.restoreAllMocks();});
const now=Date.now(),stamp=(offset:number)=>new Date(now+offset).toISOString();
const uuid="08df5c09-0973-2e54-2a2b-3b0001da8508",id=uuid.replaceAll("-","");
it("keeps current Polish contract notices and binds the source and buyer keys",()=>{
  const row={objectId:uuid,tenderId:"ocds-148610-"+uuid,organizationCountry:"PL",noticeType:"ContractNotice",
    publicationDate:stamp(-1000),submittingOffersDate:stamp(60000),organizationName:"Example",orderObject:"CSV",organizationId:"123"};
  expect(polishNotices([row,row],now)).toMatchObject([{country:"PL",buyerId:"pl-bzp-org:123"}]);
  expect(polishNotices([{...row,outdated:true},{...row,tenderId:"../other"},{...row,submittingOffersDate:stamp(0)}],now)).toEqual([]);
  expect(()=>polishNotices({},now)).toThrow();
});
it("rechecks active Ukrainian tenders and never follows arbitrary detail links",async()=>{
  const data={id,status:"active.tendering",title:"Example",tenderID:"UA-2026-12-20-001082-a",
    tenderPeriod:{startDate:stamp(-1000),endDate:stamp(60000)},procuringEntity:{name:"Example",identifier:{scheme:"UA-EDR",id:"05475854"}}};
  const f=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({data:[data,data,{...data,id:"../bad"}]}))
    .mockResolvedValueOnce(Response.json({data}));
  expect(await fetchUkraine(new AbortController().signal)).toMatchObject([{buyerId:"ua-edr:05475854",country:"UA"}]);
  expect(f).toHaveBeenCalledTimes(2);
  expect(ukrainianNotice({data:{...data,status:"complete"}},id,now)).toBeUndefined();
  expect(ukrainianNotice({data},id+"0",now)).toBeUndefined();
});
