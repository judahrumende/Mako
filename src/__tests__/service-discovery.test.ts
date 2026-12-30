import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { services } from "../commerce/service-catalog.js";
import { discoveryQuery, matchService, rankServices, serviceSignals } from "../commerce/service-discovery.js";
import {withFinance} from "../manual-finance.js";
import {growthService} from "../commerce/growth-service.js";
import { recordServiceCost,recordServiceCostComponent,recordServiceLabor } from "../commerce/service-mandate.js";
import { serviceOrders } from "../commerce/service-orders.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import {serviceQuoteSchema} from "../commerce/service-quotes.js";

vi.mock("../commerce/service-orders.js",()=>({serviceOrders:vi.fn(()=>[])}));
const ids=services.map(s=>s.id);
let home:string;
beforeEach(()=>{
  home=mkdtempSync(join(tmpdir(),"service-discovery-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
});
afterEach(()=>{
  vi.mocked(serviceOrders).mockReturnValue([]);
  vi.unstubAllEnvs();
  rmSync(home,{recursive:true,force:true});
});

it("matches transferable capabilities and rejects compound, denied or regulated work",()=>{
  for(const [text,id] of [
    ["Hotel needs survey analysis for its restaurant","feedback-analysis"],
    ["Please convert our class SRT captions into WebVTT.","webvtt"],
    ["Museum schedule to ICS","calendar"],
    ["Seeking XML sitemap for gallery portfolio","sitemap"],
    ["Deduplicate the CSV for our florist","csv-cleanup"],
    ["Extract Markdown headings","markdown-outline"]
  ])expect(matchService(text,ids)).toBe(id);
  for(const text of ["medical patient csv cleanup","CSV cleaning and XML sitemap","convert VTT to SRT",
    "do not build sitemap","investment advice","translate subtitles","I need legal advice and survey analysis",
    "unsupported business request","SRT to VTT and csv cleanup"])
    expect(matchService(text,ids)).toBeUndefined();
  expect(matchService("Need CSV cleanup",["sitemap"])).toBeUndefined();
});

it("uses verified contribution with uncertainty, rotates validation and never searches with buyer data",()=>{
  const base={requests:1,qualified:1,offers:2,completed:2,netCents:3000};
  const ranked=rankServices(ids,[
    {...base,serviceId:"csv-cleanup"},
    {...base,serviceId:"feedback-analysis",offers:6},
    {...base,serviceId:"calendar",netCents:null,requests:100},
    {...base,serviceId:"markdown-outline",pending:true},
    {...base,serviceId:"sitemap",netCents:-40}
  ]);
  expect(ranked.map(r=>r.serviceId)).toEqual(["csv-cleanup","feedback-analysis","calendar","webvtt","sitemap","markdown-outline"]);
  const validation=rankServices(ids,[]);
  const queries=Array.from({length:ids.length},(_,i)=>discoveryQuery("inbound","2026-01-0"+(i+1),validation));
  expect(new Set(queries).size).toBe(ids.length);
  expect(discoveryQuery("partners","2026-01-01",ranked.filter(r=>r.score<0))).toBeUndefined();
  expect(()=>rankServices(ids,[{...base,serviceId:"sitemap",netCents:NaN}])).toThrow();
});

it("deduplicates observed customers and holds unknown costs, reversals and undelivered payments",()=>{
  withFinance(f=>f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200}));
  growthService({action:"reconcile",approved:true,evidence:"Fixture costs",cashExpensesCents:0,
    laborCents:0,holdsCents:0,otherCommitmentsCents:0});
  const now=Date.now();
  withSales(db=>{
    demandStore(db);
    db.prepare("INSERT INTO demand_experiments(hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES('test','AU','inbound',?,60)").run(now);
    db.prepare(`INSERT INTO sales_leads(id,organization,sourceUrl,evidence,discoveredAt,stage,email,consentAt)
      VALUES('lead','private','https://buyer.example','request',?,'qualified','buyer@example.invalid',?)`).run(now,now);
    serviceQuoteSchema(db);
    db.prepare("UPDATE demand_experiments SET serviceId='csv-cleanup' WHERE id=1").run();
    db.prepare("INSERT INTO demand_parallel_leads VALUES ('lead',1)").run();
    db.prepare("INSERT INTO sales_messages(id,leadId,subject,body,state,createdAt,sentAt,kind) VALUES ('quote','lead','quote','private','sent',?,?,'quote')").run(now,now);
    db.prepare("INSERT INTO service_quotes VALUES ('quote',1,'csv-cleanup',4900,?)").run(now+1000);
    db.exec("CREATE TABLE service_orders(reference TEXT,messageId TEXT,leadId TEXT,experimentId INTEGER,serviceId TEXT,priceCents INTEGER)");
    db.prepare("INSERT INTO service_orders VALUES ('fixture','quote','lead',1,'csv-cleanup',4900)").run();
    const insert=db.prepare("INSERT INTO demand_observations(id,experimentId,kind,leadId,evidence,recordedAt) VALUES(?,1,'conversation','lead',?,?)");
    insert.run("a","Please clean my CSV",now);
    insert.run("b","CSV cleanup requested",now);
    insert.run("old","XML sitemap",now-32*86400000);
  });
  const order={reference:"fixture",experimentId:1,priceCents:4900,serviceId:"csv-cleanup",paid:true,accepted:true,reversed:false,ready:true,review:false,currency:"AUD",issuedAt:now,downloadedAt:now,transmittedAt:now,gstCents:400};
  const set=(change:Partial<typeof order>)=>vi.mocked(serviceOrders).mockReturnValue([{...order,...change}] as ReturnType<typeof serviceOrders>);
  set({});
  expect(serviceSignals(["csv-cleanup"],now)[0]).toMatchObject({qualified:1,requests:1,netCents:null,pending:true});
  recordServiceCost(order.reference,500,"Verified fixture expense");
  recordServiceLabor({reference:order.reference,minutes:0,hourlyCents:0,sourceId:"NO-LABOR-SIGNAL",evidence:"Owner confirmed no direct labor was required",approved:true});
  expect(serviceSignals(["csv-cleanup"],now)[0]).toMatchObject({completed:0,netCents:null,pending:true});
  recordServiceCostComponent({reference:order.reference,category:"acquisition",cents:0,sourceId:"ACQ-SIGNAL-1",evidence:"Owner reviewed synthetic direct inquiry; no paid acquisition used",approved:true});
  expect(serviceSignals(["csv-cleanup"],now)[0]).toMatchObject({completed:0,netCents:null,pending:true});
  recordServiceCostComponent({reference:order.reference,category:"fee",cents:0,sourceId:"FEE-SIGNAL-1",evidence:"Owner reviewed synthetic bank receipt; no processor fee applied",approved:true});
  const evidence=serviceSignals(ids,now);
  expect(evidence.find(e=>e.serviceId==="csv-cleanup")).toMatchObject({completed:1,netCents:4000});
  expect(evidence.find(e=>e.serviceId==="sitemap")?.requests).toBe(0);
  expect(JSON.stringify(evidence)).not.toContain("buyer@example");
  set({reversed:true});
  expect(serviceSignals(["csv-cleanup"],now)[0]).toMatchObject({completed:0,netCents:null,pending:true});
  withSales(db=>db.prepare("INSERT INTO sales_suppressed VALUES('buyer@example.invalid',?)").run(now));
  expect(serviceSignals(["csv-cleanup"],now)[0].requests).toBe(0);
});

it("uses the shared daily search for an approved service without exposing the lead",async()=>{
  const brave=await import("../integrations/brave-search.js");
  const mandate=await import("../commerce/commercial-mandate.js");
  const { selectServices,catalogueRevision }=await import("../commerce/service-mandate.js");
  const { withSalesLock }=await import("../dispatch-lock.js");
  const { discoverSalesLeads,restartSalesDemandTest }=await import("../sales.js");
  try{
    vi.spyOn(mandate,"commercialEnabled").mockReturnValue(true);
    vi.spyOn(brave,"braveSearchSettings").mockReturnValue({enabled:true,key:"fixture",market:"Australia"});
    const search=vi.spyOn(brave,"searchBraveForSales").mockResolvedValue([{
      url:"https://request.example/page",title:"Seeking SRT to WebVTT",description:"A museum requests caption conversion."
    }]);
    selectServices(["webvtt"],0,catalogueRevision,true);
    restartSalesDemandTest({hypothesis:"Private event hosted by customer@example.net",market:"Australia",approved:true,channel:"buyer-requests"});
    await withSalesLock(home,async lease=>{
      expect(await discoverSalesLeads(lease)).toEqual({added:1,skipped:false});
      expect(await discoverSalesLeads(lease)).toEqual({added:0,skipped:true});
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][1]).toBe("Australia request for quote srt to vtt");
    expect(serviceSignals(["webvtt"])[0]).toMatchObject({requests:1,qualified:0,completed:0,netCents:null});
  }finally{vi.restoreAllMocks();}
});
