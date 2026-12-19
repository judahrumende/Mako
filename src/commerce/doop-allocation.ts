import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "../fleet-paths.js";
import { businessSellerSummary } from "./business-sellers.js";
import { commercialEnabled, operationStore } from "./commercial-mandate.js";
import { readFinanceProjection } from "../manual-finance.js";
import { channelSelectionFor } from "./channel-selection.js";
import { offerDecisionFor } from "./offer-validation.js";

export type CanvasContent = {
  frames: Array<{ id: string; name: string; html: string; [key: string]: unknown }>;
  [key: string]: unknown;
};
export type PrivateFrameInput = { name: string; html: string; width?: 1440 | 390; fitToContent?: "height" };
export type DoopAdapter = {
  profile(): Promise<{ id: string }>;
  list(): Promise<Array<{ id: string; ownerId: string; name: string }>>;
  read(id: string): Promise<CanvasContent>;
  create(name: string): Promise<string>;
  createFrame?(id: string, frame: PrivateFrameInput): Promise<void>;
};
export type DoopConfig = {
  accountId: string;
  implementationAccepted: boolean;
  slots: Array<{ canvasId: string; fingerprint: string; preparedFor?: { businessId: string; revision: string } }>;
  creation: { allowed: boolean; maxAdditional: number; costCents: number; frameCostCents?: number; privateCreationConfirmed?: boolean };
};
export class DoopCreationRejected extends Error {
  constructor(public reason:"access"|"cost"|"capacity") { super("Canvas creation denied: "+reason+"."); }
}
export type SiteAuthority = { revision: string };
type Assignment = {
  businessId: string; canvasId: string | null; slot: number | null; name: string | null;
  revision: string; fingerprint: string | null; state: string;
};
type Intent = {
  businessId: string; revision: string; name: string; html: string; base: string; state: string; options: string;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([k,v])=>JSON.stringify(k)+":"+canonical(v)).join(",") + "}";
  return JSON.stringify(value) ?? "null";
}
export function canvasFingerprint(content: unknown): string {
  return createHash("sha256").update(canonical(content)).digest("hex");
}
function privateFile(file: string, create = false) {
  if (create) fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd=fs.openSync(file,fs.constants.O_NOFOLLOW | (create ? fs.constants.O_RDWR|fs.constants.O_CREAT : fs.constants.O_RDONLY),0o600);
  try {
    const s=fs.fstatSync(fd);
    if (!s.isFile() || s.nlink!==1 || (s.mode & 0o077)!==0 ||
        (process.getuid && s.uid!==process.getuid())) throw Error("Private Doop storage has unsafe permissions.");
  } finally { fs.closeSync(fd); }
}
export function readDoopConfig(): DoopConfig | undefined {
  const file=path.join(fleetDirectory(),"doop-allocation.json");
  if (!fs.existsSync(file)) return;
  privateFile(file);
  const c=JSON.parse(fs.readFileSync(file,"utf8")) as DoopConfig;
  const validId=(v:unknown)=>typeof v==="string" && /^[a-zA-Z0-9_-]{1,150}$/.test(v);
  if (!validId(c.accountId) || typeof c.implementationAccepted!=="boolean" ||
      !Array.isArray(c.slots) || c.slots.length!==10 ||
      c.slots.some(s=>!validId(s.canvasId) || !/^[a-f0-9]{64}$/.test(s.fingerprint) ||
        (s.preparedFor && (!validId(s.preparedFor.businessId) || !validId(s.preparedFor.revision)))) ||
      new Set(c.slots.map(s=>s.canvasId)).size!==c.slots.length ||
      new Set(c.slots.flatMap(s=>s.preparedFor?[s.preparedFor.businessId]:[])).size!==
        c.slots.filter(s=>s.preparedFor).length ||
      !c.creation || typeof c.creation.allowed!=="boolean" ||
      !Number.isSafeInteger(c.creation.maxAdditional) || c.creation.maxAdditional<0 ||
      !Number.isSafeInteger(c.creation.costCents) || c.creation.costCents<0) throw Error("Invalid private Doop configuration.");
  return c;
}
// A current, independently scoped seller and a current validated offer are both
// required. The revision changes when the public offer or seller changes.
export function siteAuthorityFor(businessId: string): SiteAuthority | undefined {
  if (!commercialEnabled() || !/^[a-zA-Z0-9_-]{1,150}$/.test(businessId)) return;
  const file=path.join(fleetDirectory(),"commercial-operation.db");
  if (!fs.existsSync(file)) return;
  const venture=operationStore(false,db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ventures'").get()
    ? db.prepare("SELECT key FROM ventures WHERE id=? AND state!='retired'").get(businessId) as {key:string}|undefined : undefined);
  if (!venture || !/^demand:[1-9][0-9]*$/.test(venture.key)) return;
  const decision=offerDecisionFor(Number(venture.key.slice(7)));
  const seller=businessSellerSummary(businessId)?.seller;
  const channel=channelSelectionFor(Number(venture.key.slice(7)));
  const identity=(()=>{try { return readFinanceProjection((_db,f)=>f.businessIdentity()); } catch { return null; }})();
  if (!decision || decision.decision!=="test" || !seller?.inbox || !seller.catalogue.length ||
      !identity || channel?.selected!=="direct" || !channel.comparisons.some(c=>c.id==="direct" && c.status==="supported")) return;
  return {revision:canvasFingerprint({businessId, seller, identity, channel:channel.selected, offer: {
    buyer:decision.buyer, problem:decision.problem, price:decision.price, sample:decision.sample,
    paymentPath:decision.paymentPath, trigger:decision.trigger
  }})};
}

export class DoopAllocator {
  constructor(private home: string, private adapter: DoopAdapter,
    private config: ()=>DoopConfig | undefined, private authority: (id:string)=>SiteAuthority | undefined) {}
  private db<T>(fn:(db:Database.Database)=>T): T {
    const file=path.join(this.home,"doop-allocations.db");
    privateFile(file,true);
    const db=new Database(file);
    try {
      db.pragma("busy_timeout=5000");
      db.exec(`CREATE TABLE IF NOT EXISTS assignments(
        businessId TEXT PRIMARY KEY, canvasId TEXT UNIQUE, slot INTEGER UNIQUE, name TEXT UNIQUE,
        revision TEXT NOT NULL, fingerprint TEXT, state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS slot_checks(
          businessId TEXT NOT NULL, slot INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL,
          PRIMARY KEY(businessId,slot));
        CREATE TABLE IF NOT EXISTS site_revisions(
          businessId TEXT NOT NULL, revision TEXT NOT NULL, fingerprint TEXT NOT NULL,
          verification TEXT, PRIMARY KEY(businessId,revision));
        CREATE TABLE IF NOT EXISTS frame_intents(
          businessId TEXT NOT NULL, revision TEXT NOT NULL, name TEXT NOT NULL, html TEXT NOT NULL,
          base TEXT NOT NULL, state TEXT NOT NULL, options TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(businessId,revision,name));`);
      if (!db.prepare<[],{name:string}>("PRAGMA table_info(frame_intents)").all().some(c=>c.name==="options"))
        db.exec("ALTER TABLE frame_intents ADD COLUMN options TEXT NOT NULL DEFAULT '{}'");
      return fn(db);
    } finally { db.close(); }
  }
  private row(id:string) {
    return this.db(db=>db.prepare<[string],Assignment>("SELECT * FROM assignments WHERE businessId=?").get(id));
  }
  private permitted(id:string) {
    const config=this.config();
    if (!config || !config.implementationAccepted) throw Error("Implementation acceptance is required.");
    const authority=this.authority(id);
    if (!authority) throw Error("Business offer or seller is not validated.");
    return {config,revision:authority.revision};
  }
  private async access(config:DoopConfig) {
    const profile=await this.adapter.profile();
    if (profile.id!==config.accountId) throw Error("Doop account ownership changed.");
    return this.adapter.list();
  }
  private assertSlot(config:DoopConfig,row:Assignment) {
    if (row.slot!==null && config.slots[row.slot]?.canvasId!==row.canvasId)
      throw Error("Supplied canvas authority changed.");
  }
  private async owned(config:DoopConfig,id:string) {
    const list=await this.access(config);
    if (!list.some(c=>c.id===id && c.ownerId===config.accountId)) throw Error("Canvas access or ownership is unavailable.");
    return this.adapter.read(id);
  }
  private noteSlot(id:string,slot:number,reason:string) {
    this.db(db=>db.prepare("INSERT OR REPLACE INTO slot_checks VALUES(?,?,?,?)").run(id,slot,reason,Date.now()));
  }
  private saveCanvas(id:string,canvasId:string,fingerprint:string) {
    this.db(db=>db.prepare("UPDATE assignments SET canvasId=?,fingerprint=?,state='reserved' WHERE businessId=? AND canvasId IS NULL")
      .run(canvasId,fingerprint,id));
  }
  private async recoverCreation(row:Assignment, config:DoopConfig) {
    const list=await this.access(config);
    const matches=list.filter(c=>c.name===row.name && c.ownerId===config.accountId);
    if (matches.length!==1) throw Error("Canvas creation is unconfirmed. Review the existing creation before retrying.");
    const content=await this.owned(config,matches[0].id);
    if (content.frames.length) throw Error("Created canvas contains unexpected work.");
    this.saveCanvas(row.businessId,matches[0].id,canvasFingerprint(content));
    return this.row(row.businessId)!;
  }
  async reserve(id:string): Promise<Assignment> {
    const {config,revision}=this.permitted(id);
    const prior=this.row(id);
    if (prior) {
      if (prior.revision!==revision) throw Error("Business revision changed. Review the existing assignment.");
      if (prior.state.startsWith("blocked-")) throw Error("Canvas creation denied: "+prior.state.slice(8)+".");
      if (!prior.canvasId) return this.recoverCreation(prior,config);
      this.assertSlot(config,prior);
      const content=await this.owned(config,prior.canvasId);
      if (canvasFingerprint(content)!==prior.fingerprint) throw Error("Canvas content changed. Review the existing assignment.");
      return prior;
    }
    const list=await this.access(config);
    const mapped=config.slots.findIndex(s=>s.preparedFor?.businessId===id);
    if (mapped>=0 && config.slots[mapped].preparedFor?.revision!==revision)
      throw Error("Supplied canvas revision requires review.");
    let unavailable=false;
    for (let slot=0;slot<config.slots.length;slot++) {
      const s=config.slots[slot];
      if ((mapped>=0 && slot!==mapped) || (s.preparedFor && s.preparedFor.businessId!==id)) {
        this.noteSlot(id,slot,"mapped-to-another-business"); continue;
      }
      if (!list.some(c=>c.id===s.canvasId && c.ownerId===config.accountId)) {
        unavailable=true; this.noteSlot(id,slot,"access-unavailable"); continue;
      }
      let content:CanvasContent;
      try { content=await this.adapter.read(s.canvasId); }
      catch { unavailable=true; this.noteSlot(id,slot,"content-unavailable"); continue; }
      if (canvasFingerprint(content)!==s.fingerprint ||
          (content.frames.length>0 && (s.preparedFor?.businessId!==id || s.preparedFor.revision!==revision))) {
        this.noteSlot(id,slot,"content-conflict"); continue;
      }
      const inserted=this.db(db=>db.transaction(()=>{
        const existing=db.prepare<[string],Assignment>("SELECT * FROM assignments WHERE businessId=?").get(id);
        if (existing) return existing;
        if (db.prepare("SELECT 1 FROM assignments WHERE canvasId=? OR slot=?").get(s.canvasId,slot)) return;
        db.prepare("INSERT INTO assignments VALUES(?,?,?,?,?,?,?)")
          .run(id,s.canvasId,slot,null,revision,s.fingerprint,"reserved");
        return this.rowIn(db,id);
      }).immediate());
      if (inserted) {
        if (inserted.revision!==revision) throw Error("Business revision changed.");
        return inserted;
      }
      this.noteSlot(id,slot,"already-reserved");
    }
    if (mapped>=0) throw Error("Supplied canvas access or content changed. Review the existing mapping.");
    if (unavailable) throw Error("Restore access to the missing supplied canvases before creating another.");
    if (!config.creation.allowed || config.creation.costCents!==0) throw Error("Only missing canvas access or zero-cost creation authority is required.");
    if (!config.creation.privateCreationConfirmed) throw Error("Confirm private canvas creation access.");
    const claim=this.db(db=>db.transaction(()=>{
      const existing=this.rowIn(db,id);
      if (existing) return {row:existing,created:false};
      const count=db.prepare<[],number>("SELECT count(*) FROM assignments WHERE name IS NOT NULL").pluck().get()!;
      if (count>=config.creation.maxAdditional) throw Error("Additional canvas capacity is exhausted.");
      const name="Mako private "+randomUUID();
      db.prepare("INSERT INTO assignments VALUES(?,?,?,?,?,?,?)").run(id,null,null,name,revision,null,"creating");
      return {row:this.rowIn(db,id)!,created:true};
    }).immediate());
    if (!claim.created) {
      if (claim.row.revision!==revision) throw Error("Business revision changed.");
      return claim.row.canvasId ? claim.row : this.recoverCreation(claim.row,config);
    }
    // Persist intent before the external call. An uncertain response is recovered
    // by the unique name and owner, and is never blindly dispatched again.
    const current=this.permitted(id);
    if (current.revision!==revision || !current.config.creation.allowed || current.config.creation.costCents!==0 ||
      !current.config.creation.privateCreationConfirmed || current.config.creation.maxAdditional<1) throw Error("Canvas creation authority changed.");
    try { await this.adapter.create(claim.row.name!); }
    catch (error) {
      if (error instanceof DoopCreationRejected)
        this.db(db=>db.prepare("UPDATE assignments SET state=? WHERE businessId=? AND canvasId IS NULL")
          .run("blocked-"+error.reason,id));
      throw error;
    }
    return this.recoverCreation(claim.row,config);
  }
  // Only a confirmed provider rejection may be retried. Ambiguous effects
  // remain reserved until their unique name can be reconciled.
  async retryRejectedCreation(id:string,confirmed:boolean) {
    const {config,revision}=this.permitted(id), row=this.row(id);
    if (!confirmed || !row || !row.state.startsWith("blocked-") || row.canvasId || row.revision!==revision)
      throw Error("Review the rejected creation before retrying.");
    const list=await this.access(config);
    if (list.some(c=>c.name===row.name && c.ownerId===config.accountId))
      throw Error("An existing canvas must be reconciled.");
    this.db(db=>db.transaction(()=>{
      const changed=db.prepare("DELETE FROM assignments WHERE businessId=? AND state=? AND canvasId IS NULL")
        .run(id,row.state).changes;
      if (changed!==1) throw Error("Canvas assignment changed.");
    }).immediate());
    return this.reserve(id);
  }
  private rowIn(db:Database.Database,id:string) {
    return db.prepare<[string],Assignment>("SELECT * FROM assignments WHERE businessId=?").get(id);
  }
  async check(id:string) {
    const {config,revision}=this.permitted(id);
    const row=this.row(id);
    if (!row || !row.canvasId || row.revision!==revision) throw Error("Canvas assignment is not ready.");
    this.assertSlot(config,row);
    const content=await this.owned(config,row.canvasId);
    if (canvasFingerprint(content)!==row.fingerprint) throw Error("Canvas content changed. Review the existing assignment.");
    return row;
  }
  // Only adds frames. No replace, delete, publish or deployment operation is exposed.
  async addFrame(id:string, revision:string, frame:PrivateFrameInput) {
    if (!frame.name || frame.name.length>100 || !frame.html || frame.html.length>1_000_000 ||
      (frame.width!==undefined && frame.width!==1440 && frame.width!==390) ||
      (frame.fitToContent!==undefined && frame.fitToContent!=="height")) throw Error("Invalid private frame.");
    const permitted=this.permitted(id);
    if (permitted.config.creation.frameCostCents!==0) throw Error("Zero-cost private frame authority is required.");
    if (revision!==permitted.revision || !this.adapter.createFrame) throw Error("Private frame generation is unavailable.");
    const row=this.row(id);
    if (!row?.canvasId || row.revision!==revision) throw Error("Canvas assignment is not ready.");
    this.assertSlot(permitted.config,row);
    const content=await this.owned(permitted.config,row.canvasId);
    const claim=this.db(db=>db.transaction(()=>{
      const prior=db.prepare<[string,string,string],Intent>("SELECT * FROM frame_intents WHERE businessId=? AND revision=? AND name=?").get(id,revision,frame.name);
      if (prior) {
        if (prior.html!==frame.html || prior.options!==JSON.stringify({width:frame.width,fitToContent:frame.fitToContent}))
          throw Error("Frame intent changed.");
        return {intent:prior,created:false};
      }
      const current=this.rowIn(db,id)!;
      if (content.frames.some(f=>f.name===frame.name) || canvasFingerprint(content)!==current.fingerprint ||
        db.prepare("SELECT 1 FROM frame_intents WHERE businessId=? AND state='pending'").get(id))
        throw Error("Canvas changed or generation is unconfirmed.");
      const intent={businessId:id,revision,name:frame.name,html:frame.html,base:JSON.stringify(content),state:"pending",options:JSON.stringify({width:frame.width,fitToContent:frame.fitToContent})};
      db.prepare("INSERT INTO frame_intents(businessId,revision,name,html,base,state,options) VALUES(@businessId,@revision,@name,@html,@base,@state,@options)").run(intent);
      return {intent,created:true};
    }).immediate());
    if (claim.created) {
      const current=this.permitted(id);
      this.assertSlot(current.config,row);
      if (current.revision!==revision || current.config.creation.frameCostCents!==0)
        throw Error("Private frame authority changed.");
      await this.adapter.createFrame(row.canvasId,frame);
    }
    return this.reconcileFrame(id,revision,frame.name);
  }
  async reconcileFrame(id:string,revision:string,name:string) {
    const permitted=this.permitted(id), row=this.row(id);
    if (!row?.canvasId || row.revision!==revision || permitted.revision!==revision) throw Error("Canvas assignment is not ready.");
    const intent=this.db(db=>db.prepare<[string,string,string],Intent>(
      "SELECT * FROM frame_intents WHERE businessId=? AND revision=? AND name=?").get(id,revision,name));
    if (!intent) throw Error("Unknown frame intent.");
    this.assertSlot(permitted.config,row);
    const content=await this.owned(permitted.config,row.canvasId);
    if (intent.state==="complete") {
      if (canvasFingerprint(content)!==row.fingerprint) throw Error("Canvas content changed. Review the existing assignment.");
      return row;
    }
    const base=JSON.parse(intent.base) as CanvasContent;
    const options=JSON.parse(intent.options) as {width?:number};
    const matches=content.frames.filter(f=>f.name===name && f.html===intent.html &&
      (options.width===undefined || f.width===options.width) &&
      !base.frames.some(old=>old.id===f.id));
    if (matches.length!==1) throw Error("Frame generation is unconfirmed. Review before retrying.");
    const rest={...content,frames:content.frames.filter(f=>f.id!==matches[0].id)};
    if (canvasFingerprint(rest)!==canvasFingerprint(base)) throw Error("Unexpected canvas work. Review before continuing.");
    this.db(db=>db.transaction(()=>{
      const current=this.rowIn(db,id)!;
      if (current.fingerprint!==canvasFingerprint(base) && current.fingerprint!==canvasFingerprint(content))
        throw Error("Canvas assignment changed.");
      db.prepare("UPDATE assignments SET fingerprint=?,state='generated' WHERE businessId=?").run(canvasFingerprint(content),id);
      db.prepare("UPDATE frame_intents SET state='complete' WHERE businessId=? AND revision=? AND name=?").run(id,revision,name);
    }).immediate());
    return this.row(id)!;
  }
  // A changed offer can only extend the original canvas after all prior
  // effects are reconciled. Existing frames are never replaced.
  async advanceRevision(id:string) {
    const {config,revision}=this.permitted(id), row=this.row(id);
    if (!row?.canvasId) throw Error("Canvas assignment is not ready.");
    this.assertSlot(config,row);
    const content=await this.owned(config,row.canvasId);
    if (canvasFingerprint(content)!==row.fingerprint) throw Error("Canvas content changed. Review the existing assignment.");
    this.db(db=>db.transaction(()=>{
      const current=this.rowIn(db,id)!;
      if (current.fingerprint!==row.fingerprint || current.revision!==row.revision ||
        db.prepare("SELECT 1 FROM frame_intents WHERE businessId=? AND state='pending'").get(id))
        throw Error("Resolve pending generation before changing revision.");
      db.prepare("INSERT OR IGNORE INTO site_revisions(businessId,revision,fingerprint) VALUES(?,?,?)")
        .run(id,row.revision,row.fingerprint);
      if (revision!==row.revision) {
        if (db.prepare("SELECT 1 FROM site_revisions WHERE businessId=? AND revision=?").get(id,revision))
          throw Error("This site revision has already been used.");
        db.prepare("UPDATE assignments SET revision=?,state='reserved' WHERE businessId=?").run(revision,id);
      }
    }).immediate());
    return this.row(id)!;
  }
  // Called by the site verifier after checking both layouts and the scoped
  // enquiry and checkout routes. Evidence stays in the private database.
  async verifyRevision(id:string,revision:string,evidence:{
    desktop:boolean; mobile:boolean; enquiry:boolean; checkout:boolean; reference:string;
  }) {
    if (!evidence || !evidence.desktop || !evidence.mobile || !evidence.enquiry || !evidence.checkout ||
      typeof evidence.reference!=="string" || !evidence.reference.trim() || evidence.reference.length>500)
      throw Error("Complete private site verification first.");
    const row=await this.check(id);
    if (row.revision!==revision) throw Error("Business revision changed.");
    this.db(db=>db.transaction(()=>{
      const current=this.rowIn(db,id)!;
      if (current.revision!==revision || current.fingerprint!==row.fingerprint ||
        db.prepare("SELECT 1 FROM frame_intents WHERE businessId=? AND state='pending'").get(id))
        throw Error("Resolve pending generation before verification.");
      db.prepare("INSERT OR REPLACE INTO site_revisions VALUES(?,?,?,?)")
        .run(id,revision,row.fingerprint,JSON.stringify(evidence));
      db.prepare("UPDATE assignments SET state='verified' WHERE businessId=?").run(id);
    }).immediate());
    return this.row(id)!;
  }
  status() {
    const config=this.config();
    const file=path.join(this.home,"doop-allocations.db");
    let assignments:Assignment[]=[];
    if (fs.existsSync(file)) {
      privateFile(file);
      const db=new Database(file,{readonly:true,fileMustExist:true});
      try { assignments=db.prepare<[],Assignment>("SELECT * FROM assignments ORDER BY slot IS NULL,slot,businessId").all(); }
      finally { db.close(); }
    }
    return {configured:!!config,accepted:config?.implementationAccepted===true,assignments:assignments.map(a=>({
      businessId:a.businessId,slot:a.slot,revision:a.revision,state:a.state
    }))};
  }
}

export function localDoopStatus(offset=0) {
  if (!Number.isSafeInteger(offset) || offset<0) throw Error("Invalid page.");
  const unavailable=async():Promise<never>=>{throw Error("Doop connection is unavailable.");};
  const status=new DoopAllocator(fleetDirectory(),{profile:unavailable,list:unavailable,read:unavailable,create:unavailable},
    readDoopConfig,siteAuthorityFor).status();
  const file=path.join(fleetDirectory(),"commercial-operation.db");
  if (!fs.existsSync(file) || !commercialEnabled()) return {...status,eligible:[],nextOffset:null};
  const candidates=operationStore(false,db=>{
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ventures'").get()) return [];
    return db.prepare<[number],{id:string}>(`SELECT id FROM ventures WHERE state!='retired'
      AND key GLOB 'demand:*' ORDER BY startedAt,id LIMIT 21 OFFSET ?`).all(offset);
  });
  const saved=new Map(status.assignments.map(a=>[a.businessId,a]));
  const eligible=candidates.slice(0,20).flatMap(({id})=>{
    const authority=siteAuthorityFor(id);
    if (!authority) return [];
    const assignment=saved.get(id);
    const checks=fs.existsSync(path.join(fleetDirectory(),"doop-allocations.db")) ?
      new Database(path.join(fleetDirectory(),"doop-allocations.db"),{readonly:true,fileMustExist:true}) : undefined;
    let reasons:Array<{reason:string;count:number}>=[];
    if (checks) {
      try {
        if (checks.prepare("SELECT 1 FROM sqlite_schema WHERE name='slot_checks'").get())
          reasons=checks.prepare<[string],{reason:string;count:number}>(
            "SELECT reason,count(*) count FROM slot_checks WHERE businessId=? GROUP BY reason").all(id);
      } finally {checks.close();}
    }
    return [{businessId:id,revision:authority.revision,state:assignment?.revision===authority.revision
      ? assignment.state : assignment ? "revision-review" : "pending",reasons}];
  });
  return {...status,eligible,nextOffset:candidates.length>20?offset+20:null};
}

// Read-only inspection for preparing private configuration. Ownership is
// checked before collecting fingerprints. The owner separately supplies any
// pre-existing Business and revision association.
export async function inspectDoopSlots(adapter:DoopAdapter,accountId:string,slots:DoopConfig["slots"]) {
  if ((await adapter.profile()).id!==accountId) throw Error("Doop account ownership changed.");
  const inventory=await adapter.list(), result:DoopConfig["slots"]=[];
  if (slots.length>10 || new Set(slots.map(s=>s.canvasId)).size!==slots.length) throw Error("Invalid supplied slots.");
  for (const slot of slots) {
    if (!inventory.some(c=>c.id===slot.canvasId && c.ownerId===accountId)) throw Error("Canvas access or ownership is unavailable.");
    result.push({...slot,fingerprint:canvasFingerprint(await adapter.read(slot.canvasId))});
  }
  return {accountId,implementationAccepted:false,slots:result,
    creation:{allowed:false,maxAdditional:0,costCents:0,frameCostCents:0}} satisfies DoopConfig;
}
