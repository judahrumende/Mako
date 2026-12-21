import {expect,it,vi} from "vitest";
import {allServices} from "../commerce/service-catalog.js";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buyerDocument,buyerDocumentPath} from "../commerce/public-offer.js";
import {industryPages} from "../commerce/buyer-guide.js";
import {locales,localPath} from "../commerce/offer-translations.js";
import {catalogueRevision,selectServices} from "../commerce/service-mandate.js";
import {restartSalesDemandTest} from "../sales.js";

it("generates linked, localised industry pages and sitemap entries only for approved offers",()=>{
  const home=mkdtempSync(join(tmpdir(),"mako-industries-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const origin="https://shop.example.invalid";
  const html=(path:string)=>buyerDocument("shop@example.invalid",origin,path).body;
  try{
    selectServices(["csv-cleanup","webvtt"],0,catalogueRevision,true);
    restartSalesDemandTest({approved:true,hypothesis:"Local services",offerVersion:"standard",freeOnly:true});
    const sitemap=html("/sitemap.xml"),robots=html("/robots.txt");
    expect(robots).toContain("Allow: /fr/industries/");
    for(const lang of locales){
      const groups=industryPages(lang,["csv-cleanup","webvtt"]);
      expect(groups.map(g=>g.id)).toEqual(["operations","publishing"]);
      for(const group of groups){
        const path=localPath(lang,"/industries/"+group.id);
        expect(buyerDocumentPath.test(path)).toBe(true);
        expect(sitemap).toContain(origin+path+"</loc>");
        expect(html(localPath(lang,"/services"))).toContain('href="'+path+'"');
        const page=html(path);
        expect(page).toContain('rel="canonical" href="'+origin+path+'"');
        expect(page.match(/hreflang=/g)).toHaveLength(5);
        for(const offer of group.offers)
          expect(page).toContain('href="'+localPath(lang,"/services/"+offer)+'"');
        expect(page).not.toContain("/services/po-extract");
      }
    }
    expect(()=>html("/industries/retail")).toThrow("Industry page unavailable");
    selectServices(["webvtt"],1,catalogueRevision,true);
    expect(html("/sitemap.xml")).not.toContain("/industries/operations");
    expect(()=>html("/industries/operations")).toThrow("Industry page unavailable");
  }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
});

it("assigns every catalogue offer to at least one industry page",()=>{
  const ids=allServices.map(s=>s.id);
  for(const lang of locales){
    const pages=industryPages(lang,ids);
    expect(ids.filter(id=>!pages.some(page=>page.offers.includes(id)))).toEqual([]);
  }
});
