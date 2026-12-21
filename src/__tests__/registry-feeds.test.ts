import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {parseFranceRegistry,parseGleif,registryFeeds} from "../commerce/registry-feeds.js";

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});
it("keeps active general legal entities and public registration identifiers only",()=>{
  const entity={legalName:{name:"Example Ltd"},jurisdiction:"GB",status:"ACTIVE",category:"GENERAL"};
  const raw={id:"12345678901234567890",attributes:{lei:"12345678901234567890",entity,registration:{status:"ISSUED"}}};
  const rows=parseGleif({data:[raw,{...raw,attributes:{...raw.attributes,entity:{...entity,category:"SOLE_PROPRIETOR"}}}]});
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({key:"lei:12345678901234567890",country:"GB",name:"Example Ltd"});
  expect(()=>parseGleif({})).toThrow();
});
it("filters French registry records to active publicly distributed companies",()=>{
  const entity={siren:"123456789",nom_raison_sociale:"Example SA",etat_administratif:"A",statut_diffusion:"O",
    nature_juridique:"5499",activite_principale:"62.01Z"};
  expect(parseFranceRegistry({results:[entity,{...entity,nature_juridique:"1000"},
    {...entity,statut_diffusion:"P"},{...entity,etat_administratif:"F"}]})).toEqual([{
      key:"siren:123456789",name:"Example SA",country:"FR",url:"https://annuaire-entreprises.data.gouv.fr/entreprise/123456789",sector:"NAF 62.01Z"
    }]);
});
it("keeps OSM attribution and references and excludes malformed local exports",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"mako-osm-"));
  try{
    const file=join(dir,"osm.json");vi.stubEnv("MAKO_OSM_EXTRACT",file);
    writeFileSync(file,JSON.stringify([{key:"node:123",name:"Example shop",country:"FR",sector:"shop books"},
      {key:"https://bad.example",name:"Bad",country:"FR"},{key:"way:9",name:"Unknown",country:"France"}]));
    const rows=await registryFeeds.osmExtract(new AbortController().signal);
    expect(rows).toEqual([{key:"osm:node:123",name:"Example shop",country:"FR",url:"https://www.openstreetmap.org/node/123",
      sector:"shop books",detail:"OpenStreetMap contributors, ODbL"}]);
    writeFileSync(file,"{}");
    await expect(registryFeeds.osmExtract(new AbortController().signal)).rejects.toThrow();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it("uses bounded public requests and propagates upstream failures",async()=>{
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(Response.json({data:[]}))
    .mockResolvedValueOnce(new Response("",{status:429}));
  await expect(registryFeeds.gleif(new AbortController().signal)).rejects.toThrow("429");
  expect(fetcher).toHaveBeenCalledTimes(2);
  const url=new URL(String(fetcher.mock.calls[0][0]));
  expect(url.hostname).toBe("api.gleif.org");
  expect(url.searchParams.get("page[size]")).toBe("100");
});
it("samples distinct regional GLEIF jurisdictions without deep pagination",async()=>{
  const fetcher=vi.spyOn(globalThis,"fetch").mockImplementation(async()=>Response.json({data:[]}));
  await registryFeeds.gleif(new AbortController().signal);
  const urls=fetcher.mock.calls.map(([url])=>new URL(String(url)));
  expect(urls).toHaveLength(3);
  expect(new Set(urls.map(u=>u.searchParams.get("filter[entity.jurisdiction]"))).size).toBe(3);
  for(const url of urls)expect(Number(url.searchParams.get("page[number]"))).toBeLessThanOrEqual(100);
});
