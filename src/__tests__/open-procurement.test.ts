import {afterEach,describe,expect,it,vi} from "vitest";
import {fetchPublicNotices,parsePublicNotices,procurementUrl} from "../commerce/open-procurement.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const release=(overrides:Record<string,unknown>={})=>({
  id:"notice",ocid:"ocds-test-123",date:"2026-12-19T12:00:00Z",tag:["tender"],
  buyer:{id:"GB-PPON-TEST",name:"Example Council"},
  tender:{title:"CSV cleanup",status:"active",tenderPeriod:{endDate:"2026-12-24T12:00:00Z"},
    documents:[{documentType:"tenderNotice",url:"https://www.find-tender.service.gov.uk/Notice/123456-2026"}]},
  ...overrides
});
afterEach(()=>vi.unstubAllGlobals());
describe("public procurement",()=>{
  it("returns scoped official notices with no contact information",()=>{
    const rows=parsePublicNotices({releases:[release()]},"fts",now);
    expect(rows).toEqual([{id:"fts:ocds-test-123",buyerId:"GB:GB-PPON-TEST",buyer:"Example Council",
      url:"https://www.find-tender.service.gov.uk/Notice/123456-2026",title:"CSV cleanup",observedAt:now,
      deadline:Date.parse("2026-12-24T12:00:00Z")}]);
  });
  it("drops withdrawn, old, expired, malformed and unofficial notices",()=>{
    const bad=release({tender:{title:"X",status:"active",tenderPeriod:{endDate:"2026-12-24T12:00:00Z"},
      documents:[{documentType:"tenderNotice",url:"https://www.find-tender.service.gov.uk.evil.test/Notice/123"}]}});
    const rows=[bad,release({ocid:"old",date:"2026-10-01T00:00:00Z"}),
      release({ocid:"missing",buyer:{name:"Unknown"}}),
      release({ocid:"withdrawn",tag:["tender"],tender:{status:"cancelled"}}),
      release({ocid:"award",date:"2026-12-18T12:00:00Z"}),
      release({ocid:"award",date:"2026-12-20T10:00:00Z",tag:["award"]}),
      release({ocid:"expired",tender:{status:"active",tenderPeriod:{endDate:"2026-12-19T12:00:00Z"}}})];
    expect(parsePublicNotices({releases:rows},"fts",now)).toEqual([]);
    expect(()=>parsePublicNotices({},"fts",now)).toThrow();
  });
  it("uses the correct source host and bounded date filters",()=>{
    expect(new URL(procurementUrl("fts",now)).searchParams.get("limit")).toBe("100");
    expect(new URL(procurementUrl("contracts",now)).searchParams.get("publishedFrom")).toBe("2026-12-13");
    expect(parsePublicNotices({releases:[release()]},"contracts",now)).toEqual([]);
  });
  it("propagates failed HTTP responses",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("",{status:429})));
    await expect(fetchPublicNotices("fts",new AbortController().signal)).rejects.toThrow("429");
  });
});
