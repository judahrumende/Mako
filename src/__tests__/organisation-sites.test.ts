import {afterEach,expect,it,vi} from "vitest";
import {mkdtempSync,rmSync,writeFileSync,chmodSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {careerTitles,crawlObservation,siteFeeds,technologyMentions} from "../commerce/organisation-sites.js";

const homes:string[]=[];
function setup(){
  const home=mkdtempSync(join(tmpdir(),"org-sites-"));homes.push(home);
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  const file=join(home,"organisation-sites.json");
  const site={id:"acme",name:"Acme",country:"CA",domain:"acme.com",
    permission:"Owner approved public research",greenhouse:"acme"};
  const write=(rows:unknown)=>writeFileSync(file,JSON.stringify(rows),{mode:0o600});
  write([site]);return {file,site,write};
}
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllEnvs();
  for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});
});
it("extracts only bounded job titles and publicly mentioned technologies",()=>{
  expect(careerTitles("greenhouse",{jobs:[{title:"Engineer",name:"Private Person"},{title:"Engineer"},
    {title:"person@example.org"},{title:"Design Lead"}]})).toEqual(["Design Lead","Engineer"]);
  expect(careerTitles("lever",[{text:"Designer"},{text:"Designer"}])).toEqual(["Designer"]);
  expect(()=>careerTitles("greenhouse",{})).toThrow();
  expect(technologyMentions("Uses Shopify and WordPress. Shopify is mentioned.")).toEqual(["Shopify","WordPress"]);
});
it("accepts only successful exact URL crawl captures",()=>{
  const row={url:"https://acme.com/",status:"200",timestamp:"20261201120000",digest:"7R2CIN6GF6Q6ESDIBYADLOX3YVMSGQR3"};
  expect(crawlObservation(JSON.stringify(row),"https://acme.com/")).toBe(row.digest);
  expect(crawlObservation(JSON.stringify({...row,url:"http://acme.com/"}),"https://acme.com/")).toBeUndefined();
  expect(crawlObservation(JSON.stringify({...row,status:"404"}),"https://acme.com/")).toBeUndefined();
});
it("requires private explicit grants and invalidates a saved feed when permission changes",async()=>{
  const {file,site,write}=setup();
  const read=Object.values(siteFeeds())[0];
  const fetcher=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({jobs:[{title:"Data Analyst"}]}));
  const rows=await read(new AbortController().signal);
  expect(rows).toMatchObject([{name:"Acme",country:"CA",domain:"acme.com",event:"hiring",detail:"Public job titles: Data Analyst"}]);
  write([{...site,permission:"Permission revoked"}]);
  await expect(read(new AbortController().signal)).rejects.toThrow("permission");
  expect(fetcher).toHaveBeenCalledTimes(1);
  write([site]);chmodSync(file,0o644);
  expect(siteFeeds()).toEqual({});
});
it("rejects unsupported website destinations and mismatched domains",()=>{
  const {write,site}=setup();
  write([{...site,greenhouse:undefined,website:"http://127.0.0.1/",crawl:"https://other.com/"}]);
  expect(siteFeeds()).toEqual({});
});
