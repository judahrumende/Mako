import { backfillLegacyBusinessPlans, businessPlanWorkspaceId, createBusinessPlan, readBusinessPlan } from "./business-plan-store.js";
import {businessSellerView} from "./business-sellers.js";
import {editionStatus,proposeEdition} from "./edition-publication.js";
import {etsyStatus} from "./etsy-publisher.js";
import {marketplaceStatus} from "./marketplace-store.js";
import {productReadiness} from "./product-readiness.js";
import {products} from "./products/index.js";
import {fulfilService,verifyService} from "./service-catalog.js";
import {randomUUID} from "node:crypto";
import type Database from "better-sqlite3";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";
import {operationStore,commercialMandate} from "./commercial-mandate.js";
import {businessTemplates,renderBusinessPlan,type PlanSettings} from "./business-templates.js";

type DB=Database.Database;
type Copy={id:string; template:string; brand:string; snapshot:string; experimentId:number|null; parentId:number|null};
export function brandIdentity(name:string){
  return name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ");
}
export function copySchema(db:DB){
  db.exec(`CREATE TABLE IF NOT EXISTS business_copies(
    id TEXT PRIMARY KEY, template TEXT NOT NULL, brand TEXT NOT NULL, identity TEXT UNIQUE NOT NULL,
    snapshot TEXT NOT NULL, parentId INTEGER REFERENCES demand_experiments(id),
    experimentId INTEGER UNIQUE REFERENCES demand_experiments(id));
    CREATE TABLE IF NOT EXISTS business_intake(
      leadId TEXT PRIMARY KEY REFERENCES sales_leads(id), copyId TEXT NOT NULL REFERENCES business_copies(id));`);
}
function view(row:Copy){
  const plan=JSON.parse(row.snapshot);
  const trial=row.experimentId;
  const metrics=trial && commercialMandate() ? operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='ventures'").get())return;
    return db.prepare("SELECT id,managerId,state,netCents,exposure,evidence,reason FROM ventures WHERE key=? ORDER BY generation DESC LIMIT 1").get("demand:"+trial);
  }):null;
  const liveOffer=products.has(row.template) && plan.version===1
    ?renderBusinessPlan({template:row.template,brand:row.brand,audience:plan.audience,market:plan.market,voice:plan.voice}):undefined;
  return {id:row.id,trial,metrics:metrics??null,plan,liveOffer,...businessSellerView(row.id,"chief-of-staff")};
}
export function saveBusinessCopy(settings:PlanSettings){
  return withSales(db=>db.transaction(()=>{
    demandStore(db); copySchema(db);
    const plan=renderBusinessPlan(settings);
    const key=brandIdentity(plan.brand);
    if(/^(?:archipelago|mako) [a-z0-9-]+ [0-9]+$/.test(key))throw Error("Use a distinct brand for your own copy.");
    const snapshot=JSON.stringify(plan);
    const prior=db.prepare<[string],Copy>("SELECT * FROM business_copies WHERE identity=?").get(key);
    if(prior){
      if(prior.snapshot!==snapshot)throw Error("Choose a unique brand. Existing plans are immutable.");
      return view(prior);
    }
    const id=randomUUID();
    db.prepare("INSERT INTO business_copies(id,template,brand,identity,snapshot) VALUES(?,?,?,?,?)")
      .run(id,plan.template,plan.brand,key,snapshot);
    return {id,trial:null,plan};
  }).immediate());
}

// Create only on eligible, observed demand, in the same Sales transaction
// as admission. This reserved namespace is never used for a private draft.
export function createProductTrial(db:DB,template:string,trial:number,parent:number){
  if(!products.has(template))return;
  const brand="Mako "+template+" "+trial;
  const plan=renderBusinessPlan({template,brand});
  db.prepare(`INSERT INTO business_copies(id,template,brand,identity,snapshot,parentId,experimentId)
    VALUES (?,?,?,?,?,?,?)`).run("auto-"+trial,template,brand,brandIdentity(brand),JSON.stringify(plan),parent,trial);
}

export function brandForTrial(db:DB,id:number,includeAutomatic=false){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='business_copies'").get())return "";
  return db.prepare<[number],{brand:string}>("SELECT brand FROM business_copies WHERE experimentId=?"+(includeAutomatic?"":" AND id NOT LIKE 'auto-%'")).get(id)?.brand??"";
}

export const planDescription="Chief only. Use investigate with the sourced opportunity reference in id, a short problem, template, brand, audience and market to save a hypothetical private proposal. Use inspect with its plan ID to read it. Use link-copies to index legacy snapshots, passing the previous next cursor in id. Use propose-edition to privately draft an original download for seller review. Pass template ID, brand as title, audience as summary and voice as exact generator input per sample. Never include real buyer material or private data. Use editions for direct publication status (optional template ID), etsy for marketplace status, list for 57 templates, readiness for local launch checks by template, sample for a verified example using only built-in input, preview or save for a private branded plan, read for one copy by ID, copies for saved brands (pass last rowid in id to page). Use empty strings for defaults. Route qualified enquiries by an exact [Brand] prefix. No trading or funding authority.";
export const planFields={action:"string",template:"string",brand:"string",audience:"string",market:"string",voice:"string",id:"string",problem:"string"} as const;
export function planCommand(args:Record<string,unknown>,before:()=>void){
  if(!args || typeof args!=="object")throw Error("Missing plan settings.");
  if (args.action === "link-copies") {
    before();
    return JSON.stringify(backfillLegacyBusinessPlans(Number(args.id || 0)));
  }
  if (args.action === "investigate" || args.action === "inspect") {
    if ("workspaceId" in args || "ownerId" in args) throw Error("Invalid plan scope.");
    const workspaceId = businessPlanWorkspaceId();
    if (typeof args.id !== "string" || !args.id.trim()) throw Error("Provide a plan or opportunity reference.");
    if (args.action === "inspect") {
      const plan = readBusinessPlan(workspaceId, args.id);
      if (!plan) throw Error("Private plan unavailable.");
      return JSON.stringify(plan);
    }
    if (typeof args.problem !== "string" || !args.problem.trim()) throw Error("Describe the buyer problem.");
    before();
    return JSON.stringify(createBusinessPlan({
      workspaceId, requestId: "chief:" + args.id, opportunityId: args.id, problem: args.problem,
      templateId: String(args.template), internalName: String(args.brand ?? ""),
      buyer: String(args.audience ?? ""), market: String(args.market ?? ""),
    }));
  }
  if(args.action==="propose-edition"){
    before();
    return JSON.stringify(proposeEdition(String(args.template),String(args.brand??""),String(args.audience??""),String(args.voice??"")));
  }
  if(args.action==="editions")return JSON.stringify(editionStatus(String(args.template||"")));
  if(args.action==="etsy")return JSON.stringify({...etsyStatus(),reconciliation:marketplaceStatus()});
  if(args.action==="readiness")return JSON.stringify(productReadiness(String(args.template)));
  if(args.action==="sample"){
    const p=products.get(String(args.template));
    if(!p)throw Error("Choose a downloadable product.");
    const result=fulfilService(p.id,p.example);
    if(!verifyService(p.id,p.example,result))throw Error("Sample verification failed.");
    return JSON.stringify({sample:true,input:p.example,filename:result.filename,mime:result.mime,
      bytes:Buffer.byteLength(result.content),preview:result.content.slice(0,2500),truncated:result.content.length>2500});
  }
  if(args.action==="list")return businessTemplates.map(t=>t.id+" · "+t.name).join("\n");
  if(args.action==="read" || args.action==="copies"){
    return withSales(db=>{
      demandStore(db);copySchema(db);
      if(args.action==="copies")return JSON.stringify(db.prepare("SELECT rowid,id,brand,template,experimentId FROM business_copies WHERE rowid>? ORDER BY rowid LIMIT 20").all(Number(args.id)||0));
      const row=db.prepare<[string],Copy>("SELECT * FROM business_copies WHERE id=?").get(String(args.id));
      if(!row)throw Error("Unknown business.");
      return JSON.stringify(view(row));
    });
  }
  const settings={template:args.template,brand:args.brand,audience:args.audience,market:args.market,voice:args.voice} as PlanSettings;
  if(args.action==="preview")return JSON.stringify(renderBusinessPlan(settings));
  if(args.action!=="save")throw Error("Choose a plan operation.");
  before();
  return JSON.stringify(saveBusinessCopy(settings));
}
