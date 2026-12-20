import {describe,expect,it,vi} from "vitest";
import {parseReferenceRates,estimatedPrice,refreshReferenceRates,currentReferenceRates,referenceRateUrl} from "../commerce/reference-currencies.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const xml=`<?xml version="1.0"?><Envelope xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
<Cube><Cube time='2026-12-18'><Cube currency='AUD' rate='2.0'/><Cube currency='USD' rate='1.2'/>
<Cube currency='GBP' rate='0.8'/><Cube currency='JPY' rate='160'/></Cube></Cube></Envelope>`;

describe("ECB reference rates",()=>{
  it("uses cross rates and preserves the AUD amount for settlement",()=>{
    const rates=parseReferenceRates(xml,now)!;
    expect(rates.date).toBe("2026-12-18");
    expect(estimatedPrice(10000,"USD",rates,"en")).toContain("60.00");
    expect(estimatedPrice(10000,"EUR",rates,"en")).toContain("50.00");
    expect(estimatedPrice(10000,"XYZ",rates,"en")).toBeUndefined();
  });
  it("rejects missing, stale, future, malformed and duplicate rates",()=>{
    for(const bad of [xml.replace("2026-12-18","2026-12-01"),xml.replace("2026-12-18","2027-01-01"),
      xml.replace("2026-12-18","2026-02-30"),xml.replace("AUD","XXX"),
      xml.replace("USD","AUD"),xml.replace("2.0","0")])expect(parseReferenceRates(bad,now)).toBeUndefined();
  });
  it("refreshes once for concurrent requests and keeps the last good sample on failure",async()=>{
    const fetcher=vi.fn(async()=>new Response(xml));
    await Promise.all([refreshReferenceRates(fetcher as typeof fetch,now),refreshReferenceRates(fetcher as typeof fetch,now)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(referenceRateUrl,expect.objectContaining({redirect:"error"}));
    await refreshReferenceRates((async()=>{throw Error("offline");}) as typeof fetch,now+7*3600000);
    expect(currentReferenceRates(now)?.date).toBe("2026-12-18");
    expect(currentReferenceRates(now+8*86400000)).toBeUndefined();
  });
});
