import {draftRows,decideDraft} from "../commerce/edition-drafts.js";
import {editionInput,nextEditionBrief} from "../commerce/edition-publication.js";
import {planCommand} from "../commerce/business-copies.js";
import {it,expect,vi} from "vitest";
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance} from "../manual-finance.js";
import {commercialTick} from "../dashboard/commercial-operation.js";
import {decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {productServices} from "../commerce/products/index.js";
import {catalogueRevision,selectServices} from "../commerce/service-mandate.js";
import {matchService,serviceSignals} from "../commerce/service-discovery.js";
import {buyerDocument} from "../commerce/public-offer.js";
import {editionReview,editionStatus,setEditionPublishing,publishedEditions,publishEditions,isEditionPublished,releaseBasis} from "../commerce/edition-publication.js";
import {restartSalesDemandTest} from "../sales.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {growthService} from "../commerce/growth-service.js";
import * as mail from "../sales-mail.js";

const day=86400000;
const base={serviceId:"colouring",requests:1,qualified:1,offers:1,completed:1,netCents:1400};
it("scales measured contribution and waits for qualified demand elsewhere",()=>{
  expect(releaseBasis(base,1,1,day)).toBeUndefined();
  expect(releaseBasis(base,1,1,day+1)).toBe("positive contribution");
  for(const e of [{pending:true},{netCents:-1},{netCents:null},{netCents:0},{completed:0,offers:10}]){
    expect(releaseBasis({...base,...e},1,0,4*day)).toBeUndefined();
  }
  const demand={...base,completed:0,netCents:null};
  expect(releaseBasis(demand,1,0,2*day)).toBe("qualified demand");
  expect(releaseBasis(demand,2,0,3*day)).toBeUndefined();
  expect(releaseBasis({...demand,qualified:0},1,0,3*day)).toBeUndefined();
  expect(releaseBasis({...demand,netCents:-1},1,0,3*day)).toBeUndefined();
});

it("publishes all selected product types on commercial review with routable enquiries and revocable feeds",async()=>{
  const home=mkdtempSync(join(tmpdir(),"editions-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  const email="sales@example.invalid",origin="https://buyer.example.invalid";
  vi.spyOn(mail,"mailStatus").mockReturnValue({connected:true,email});
  try{
    const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Review sales.",openRouterKey:"fixture"});
    const file=join(dir,"agent.json");
    writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
    setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
    privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
    withFinance(f=>{
      f.saveBank({name:"Fixture",bsb:"032001",accountNumber:"123456"});
      f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"private@example.invalid",gst:"not-registered",approved:true});
      f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    });
    const ids=productServices.map(s=>s.id);
    selectServices(ids,0,catalogueRevision,true);
    restartSalesDemandTest({approved:true,hypothesis:"Private buyer assumption",channel:"inbound",serviceOnly:true,freeOnly:true});
    decideOperation(true,0,true);
    expect(publishedEditions()).toEqual([]);
    const review=editionReview();
    expect(review.products).toHaveLength(50);
    expect(()=>setEditionPublishing("changed")).toThrow();
    setEditionPublishing(review.binding);
    const now=Date.now();
    await commercialTick(now);
    expect(editionStatus().released).toBe(50);
    await commercialTick(now+30000);
    const releases=publishedEditions();
    expect(releases).toHaveLength(50);
    const page=(path:string)=>buyerDocument(email,origin,path).body;
    const sitemap=page("/sitemap.xml"),rss=page("/products.rss");
    expect(rss.match(/<item>/g)).toHaveLength(50);
    expect(rss).not.toMatch(/private@|Private buyer|qualified demand|contribution|checksum/);
    for(const e of releases){
      expect(sitemap).toContain(origin+e.path);
      expect(rss).toContain(origin+e.path);
      const html=page(e.path);
      const query=new URL(html.match(/href="(mailto:[^"]+)"/)![1].replaceAll("&amp;","&")).searchParams;
      expect(query.get("subject")).toContain("[edition:"+e.serviceId+":0]");
      expect(matchService(query.get("subject")+" "+query.get("body"),ids)).toBe(e.serviceId);
      expect(html).not.toContain("Example input");
    }
    // A genuine qualified request can unlock the second trial only after
    // accounting is reconciled and all recorded costs are allocated.
    withSales(db=>{
      demandStore(db);
      const trial=db.prepare("SELECT id FROM demand_experiments ORDER BY id LIMIT 1").pluck().get() as number;
      db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt)
        VALUES('qualified-fixture','Fixture buyer','https://buyer.example/fixture','Koala bedtime story',?,'qualified','buyer@example.invalid',?)`).run(now,now);
      db.prepare("INSERT INTO demand_observations(id,experimentId,kind,leadId,evidence,recordedAt) VALUES('qualified-fixture',?,'conversation','qualified-fixture','Please make a koala bedtime story',?)").run(trial,now);
    });
    const reconcile=(cashExpensesCents:number)=>growthService({action:"reconcile",approved:true,
      evidence:"Fixture reconciliation",cashExpensesCents,laborCents:0,holdsCents:0,otherCommitmentsCents:0});
    reconcile(100);
    const demandSignals=serviceSignals(ids,now+2*day);
    expect(demandSignals.find(e=>e.serviceId==="bedtime")).toMatchObject({qualified:1,completed:0,netCents:null});
    expect(publishEditions(demandSignals,now+2*day)).toBe(0);
    reconcile(0);
    expect(publishEditions(serviceSignals(ids,now+2*day),now+2*day)).toBe(1);
    expect(publishEditions(serviceSignals(ids,now+2*day),now+2*day)).toBe(0);
    const signals=serviceSignals(ids);
    const winners=signals.map(e=>e.serviceId===base.serviceId?base:e);
    expect(publishEditions(winners,now+day)).toBe(1);
    expect(publishEditions(winners,now+day)).toBe(0);
    expect(publishEditions(winners,now+2*day)).toBe(1);
    expect(isEditionPublished(base.serviceId,2)).toBe(true);
    expect(editionStatus().released).toBe(53);
    setEditionPublishing(null);
    expect(()=>page("/products.rss")).toThrow();
    expect(()=>page(releases[0].path)).toThrow();
    setEditionPublishing(review.binding);
    expect(publishedEditions()).toHaveLength(53);
    expect(nextEditionBrief(["colouring"])).toEqual({serviceId:"colouring",issued:3});
    const proposal={action:"propose-edition",template:"colouring",brand:"Pencil club",audience:"Shared wildlife drawings personalised for Banksia.",voice:"Banksia"};
    const denied=()=>{throw Error("denied");};
    expect(()=>planCommand(proposal,denied)).toThrow("denied");
    const result=JSON.parse(planCommand(proposal,()=>{}));
    expect(JSON.parse(planCommand(proposal,()=>{}))).toEqual(result);
    expect(draftRows(review.binding,false)).toHaveLength(1);
    expect(()=>planCommand({...proposal,voice:"Other"},()=>{})).toThrow();
    expect(nextEditionBrief(["colouring"])).toBeUndefined();
    expect(page("/products.rss")).not.toContain("Pencil club");
    expect(publishEditions(winners,now+3*day)).toBe(0);
    expect(()=>decideDraft(review.binding,"wrong",true)).toThrow();
    setEditionPublishing(null);
    expect(()=>decideDraft(review.binding,result.key,true)).toThrow(/grant/i);
    setEditionPublishing(review.binding);
    const originalDigest=draftRows(review.binding,false)[0].digest;
    operationStore(true,db=>db.prepare("UPDATE edition_drafts SET digest='changed' WHERE key=?").run(result.key));
    expect(()=>decideDraft(review.binding,result.key,true)).toThrow(/changed/i);
    operationStore(true,db=>db.prepare("UPDATE edition_drafts SET digest=? WHERE key=?").run(originalDigest,result.key));
    decideDraft(review.binding,result.key,true);
    expect(publishEditions(winners,now+3*day)).toBe(1);
    expect(page("/products.rss")).toContain("Pencil club");
    expect(editionInput("colouring",3)?.input).toBe("Banksia");
    expect(nextEditionBrief(["colouring"])).toEqual({serviceId:"colouring",issued:4});
    const checksum=publishedEditions().find(e=>e.serviceId==="colouring"&&e.idx===0)!.checksum;
    operationStore(true,db=>db.prepare("UPDATE product_releases SET checksum='changed' WHERE binding=? AND serviceId='colouring' AND idx=0").run(review.binding));
    expect(()=>publishEditions(winners,now+4*day)).toThrow(/release history/i);
    operationStore(true,db=>db.prepare("UPDATE product_releases SET checksum=? WHERE binding=? AND serviceId='colouring' AND idx=0").run(checksum,review.binding));
    withFinance(f=>f.saveBusinessIdentity({name:"Changed seller",abn:"51824753556",contact:"private@example.invalid",gst:"not-registered",approved:true}));
    expect(publishedEditions()).toEqual([]);
    expect(publishEditions(winners,now+4*day)).toBe(0);
    selectServices([ids[0]],1,catalogueRevision,true);
    expect(isEditionPublished(ids[0],0)).toBe(false);
    expect(page("/sitemap.xml")).not.toContain("/editions/");
  }finally{
    vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},30000);
