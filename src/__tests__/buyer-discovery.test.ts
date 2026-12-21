import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { createDeliveryServer } from "../dashboard/service-delivery.js";
import * as mandate from "../commerce/commercial-mandate.js";
import { catalogueRevision, selectServices } from "../commerce/service-mandate.js";
import { buyerDocument } from "../commerce/public-offer.js";
import { restartSalesDemandTest } from "../sales.js";
import * as mail from "../sales-mail.js";

const origin="https://shop.example.invalid";
const email="shop@example.invalid";
it.each(["http://shop.example.invalid","https://user@shop.example.invalid","https://shop.example.invalid/a","https://127.0.0.1","https://private.local","https://[::1]"])("rejects unsafe canonical origin %s",value=>{
  expect(()=>buyerDocument(email,value,"/services")).toThrow("Invalid buyer origin");
});

it("publishes only current offers through the isolated buyer listener",async()=>{
  const home=mkdtempSync(join(tmpdir(),"buyer-discovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL",email);
  const enabled=vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
  vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email});
  const server=createDeliveryServer(origin);
  try{
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const addr=server.address();
    if(!addr || typeof addr==="string")throw Error();
    const get=(path:string)=>fetch("http://127.0.0.1:"+addr.port+path,{headers:{"x-forwarded-host":"poison.invalid"}});
    selectServices(["csv-cleanup","calendar"],0,catalogueRevision,true);
    expect((await get("/sitemap.xml")).status).toBe(404);
    restartSalesDemandTest({approved:true,hypothesis:"Private buyer assumption",offerVersion:"standard",freeOnly:true});
    const robots=await (await get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /");
    expect(robots).toContain("Sitemap: "+origin+"/sitemap.xml");
    const sitemap=await get("/sitemap.xml");
    expect(sitemap.headers.get("content-type")).toContain("application/xml");
    const xml=await sitemap.text();
    expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]).sort()).toEqual(
      ["","/es","/fr","/pt"].flatMap(prefix=>["/services","/services/calendar","/services/csv-cleanup","/industries/operations","/industries/planning"].map(path=>origin+prefix+path)).sort());
    expect(robots).toContain("Allow: /fr/services/");
    expect((await get("/pt/industries/operations")).status).toBe(200);
    expect(await (await get("/pt/services/csv-cleanup")).text()).toContain("Limpeza de CSV");
    expect((await get("/es/download")).status).toBe(404);
    const catalogue=await (await get("/services")).text();
    expect(catalogue).toContain('href="/services/csv-cleanup"');
    const page=await (await get("/services/csv-cleanup")).text();
    const url=origin+"/services/csv-cleanup";
    expect(page).toContain('<link rel="canonical" href="'+url+'">');
    expect(JSON.parse(page.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1])).toMatchObject({
      "@type":"Product",name:"CSV cleanup",url,offers:{"@type":"Offer",priceCurrency:"AUD",price:"49.00",url}
    });
    expect(page).toContain("mailto:"+email+"?subject=CSV%20cleanup%20enquiry&amp;body=Please%20send%20me%20a%20quote%20for%20csv%20cleanup.%20You%20may%20reply%20about%20this%20enquiry%20only.");
    expect(xml+page+catalogue+robots).not.toMatch(/poison|127\.0\.0\.1|Private buyer|\/download|\/api\//);
    expect((await get("/api/commercial-operation")).status).toBe(404);
    selectServices(["calendar"],1,catalogueRevision,true);
    expect((await get("/services/csv-cleanup")).status).toBe(404);
    expect((await get("/pt/industries/operations")).status).toBe(404);
    expect((await get("/es/services/csv-cleanup")).status).toBe(404);
    expect(await (await get("/sitemap.xml")).text()).not.toContain("csv-cleanup");
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL","other@example.invalid");
    expect((await get("/sitemap.xml")).status).toBe(404);
    vi.stubEnv("ARCHIPELAGO_PUBLIC_SALES_EMAIL",email);
    enabled.mockReturnValue(false);
    for(const path of ["/services","/services/calendar","/sitemap.xml","/robots.txt"])
      expect((await get(path)).status).toBe(404);
  }finally{
    server.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});
