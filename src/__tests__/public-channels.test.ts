import {it,expect,vi,afterEach} from "vitest";
import {fetchCommunity} from "../commerce/channel-community.js";
import {fetchJobs} from "../commerce/channel-jobs.js";
import {fetchGithubIssues} from "../commerce/channel-github.js";
import {fetchFreelance} from "../commerce/channel-freelance.js";
const signal=new AbortController().signal;
const now=Date.now()-60000;
const respond=(data:unknown)=>vi.stubGlobal("fetch",async()=>Response.json(data));
afterEach(()=>vi.unstubAllGlobals());
it("keeps community questions and budget requests anonymous",async()=>{
  respond({hits:["Ask HN: Can anyone recommend a CSV cleanup tool?","Ask HN: What did you read today?"].map((title,i)=>({title,objectID:String(i+1000),created_at_i:Math.floor(now/1000)}))});
  expect(await fetchCommunity(signal)).toMatchObject([{strength:"aggregate",buyerId:"",buyer:""}]);
  const project={id:1234,status:"active",frontend_project_status:"open",deleted:false,nonpublic:false,seo_url:"data/CSV-cleanup",time_submitted:now/1000|0,bidperiod:7,title:"CSV cleanup",budget:{minimum:30,maximum:80},currency:{code:"USD"},language:"en"};
  respond({result:{projects:[project,{...project,nonpublic:true},{...project,budget:null}]}});
  expect(await fetchFreelance(signal)).toMatchObject([{strength:"aggregate",buyerId:"",evidence:expect.stringContaining("USD")}]);
});
it("excludes pull requests, outsiders and closed issues",async()=>{
  const issue={state:"open",title:"Generate XML sitemap",html_url:"https://github.com/octo/docs/issues/2",author_association:"MEMBER",created_at:new Date(now).toISOString(),id:42};
  const issues=[issue,{...issue,id:50,html_url:"https://github.com/individual/docs/issues/3"},
    {...issue,id:51,state:"closed"},{...issue,id:52,pull_request:{}},{...issue,id:53,author_association:"NONE"}];
  vi.stubGlobal("fetch",async (url:string)=>Response.json(url.includes("/search/")?{items:issues}:
    url.endsWith("/octo")?{id:12,type:"Organization",login:"octo"}:{id:13,type:"User",login:"individual"}));
  expect(await fetchGithubIssues(signal)).toMatchObject([{buyer:"octo",strength:"signal"}]);
});
it("requires an official jobs URL and a fresh posting",async()=>{
  const post={id:55,url:"https://jobicy.com/jobs/55-analyst",companyName:"Example",companySlug:"example",jobTitle:"Survey analysis specialist",pubDate:new Date(now).toISOString()};
  respond({jobs:[post,{...post,url:"https://example.org"},{...post,pubDate:"2020-01-01"}]});
  expect(await fetchJobs(signal)).toMatchObject([{buyer:"Example",strength:"signal"}]);
});
it("fails closed on malformed feeds and oversized data",async()=>{
  respond({});
  await expect(fetchJobs(signal)).rejects.toThrow();
  vi.stubGlobal("fetch",async()=>new Response("{}",{headers:{"content-length":"100000000"}}));
  await expect(fetchCommunity(signal)).rejects.toThrow();
});
