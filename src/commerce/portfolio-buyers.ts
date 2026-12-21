// Restricted portfolio index. Only collision decisions and aggregate counts leave
// this module. Evidence and contact details remain in the owning Business.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";

type Store=Database.Database;
type Observation={identity:string;aliases?:string[];source:string;observedAt:number;intentKey?:string};
export type BuyerDisposition="first"|"repeat"|"renewed"|"replay"|"review";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
function key(raw:string):string {
  if(typeof raw!=="string" || !raw.trim() || raw.length>500 || /[\x00-\x1f\x7f]/.test(raw))throw Error("Invalid buyer identity.");
  const s=raw.trim().replace(/^email:/i,"");
  if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))return "email:"+s.toLowerCase();
  if(/^email:/i.test(raw.trim()))throw Error("Invalid buyer email.");
  if(/^domain:/i.test(s)){
    const domain=s.slice(7).toLowerCase().replace(/\.$/,"");
    if(!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain))throw Error("Invalid buyer domain.");
    return "domain:"+domain;
  }
  if(/^https?:\/\//i.test(s)){
    const u=new URL(s);
    if(u.username || u.password)throw Error("Invalid buyer URL.");
    u.hash="";
    for(const k of [...u.searchParams.keys()])if(/^utm_/i.test(k))u.searchParams.delete(k);
    return "url:"+u.toString();
  }
  return "id:"+s;
}
const digest=(s:string)=>hash(key(s));
// Earlier versions could store a prefixed address as email:email:address.
// Resolve both hashes when an address is encountered so old withdrawals and
// ownership records remain effective without needing the original address.
function identityKeys(raw:string){
  const normalized=key(raw);
  return normalized.startsWith("email:")?[hash(normalized),hash("email:"+normalized)]:[hash(normalized)];
}
function schema(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS portfolio_buyers(
    id TEXT PRIMARY KEY, review INTEGER NOT NULL DEFAULT 0, suppressed INTEGER NOT NULL DEFAULT 0,
    owner TEXT);
    CREATE TABLE IF NOT EXISTS portfolio_buyer_keys(key TEXT PRIMARY KEY,buyer TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS portfolio_buyer_key_id ON portfolio_buyer_keys(buyer);
    CREATE TABLE IF NOT EXISTS portfolio_buyer_seen(
      business TEXT NOT NULL,buyer TEXT NOT NULL,firstAt INTEGER NOT NULL,
      PRIMARY KEY(business,buyer));
    CREATE TABLE IF NOT EXISTS portfolio_buyer_events(
      business TEXT NOT NULL,event TEXT NOT NULL,buyer TEXT NOT NULL,kind TEXT NOT NULL,
      PRIMARY KEY(business,event));
    CREATE TABLE IF NOT EXISTS portfolio_buyer_intents(
      business TEXT NOT NULL,buyer TEXT NOT NULL,intent TEXT NOT NULL,
      PRIMARY KEY(business,buyer,intent));
    CREATE TABLE IF NOT EXISTS portfolio_buyer_withdrawals(key TEXT PRIMARY KEY,at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS portfolio_buyer_migrations(version INTEGER PRIMARY KEY);`);
  if(!db.prepare("SELECT 1 FROM portfolio_buyer_migrations WHERE version=1").get()){
    db.transaction(()=>{
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='finder_handoffs'").get()){
        const read=db.prepare<[number],{seq:number;businessId:string;identity:string;evidence:string}>(
          "SELECT rowid seq,businessId,identity,evidence FROM finder_handoffs WHERE rowid>? ORDER BY rowid LIMIT 500");
        const statements=buyerStatements(db);
        let cursor=0;
        for(;;){
          const rows=read.all(cursor);
          if(!rows.length)break;
          for(const row of rows){
            cursor=row.seq;
            const e=JSON.parse(row.evidence) as Observation;
            const result=recordInStore(db,row.businessId,e,statements);
            if(result.disposition!=="review" && row.identity!==result.buyer){
              db.prepare("INSERT OR IGNORE INTO finder_handoffs(businessId,identity,finderId,evidence) SELECT businessId,?,finderId,evidence FROM finder_handoffs WHERE businessId=? AND identity=?")
                .run(result.buyer,row.businessId,row.identity);
              db.prepare("DELETE FROM finder_handoffs WHERE businessId=? AND identity=?").run(row.businessId,row.identity);
            }
          }
          // Newly inserted canonical rows may also be visited. They are
          // already indexed and do not create another canonical row.
        }
      }
      db.prepare("INSERT OR IGNORE INTO portfolio_buyer_migrations VALUES(1)").run();
    }).immediate();
  }
}
function lookup(db:Store,k:string){
  return db.prepare<[string],{buyer:string}>("SELECT buyer FROM portfolio_buyer_keys WHERE key=?").get(k)?.buyer;
}
// Prepare once per connection. The connection is closed by operationStore after
// the batch, so cached statements cannot outlive their database.
function buyerStatements(db:Store){
  return {
    lookup:db.prepare<[string],{buyer:string}>("SELECT buyer FROM portfolio_buyer_keys WHERE key=?"),
    flag:db.prepare("UPDATE portfolio_buyers SET review=1 WHERE id=?"),
    insertKey:db.prepare("INSERT OR IGNORE INTO portfolio_buyer_keys VALUES(?,?)"),
    insertBuyer:db.prepare("INSERT INTO portfolio_buyers(id) VALUES(?)"),
    withdrawn:db.prepare("SELECT 1 FROM portfolio_buyer_withdrawals WHERE key=?"),
    suppress:db.prepare("UPDATE portfolio_buyers SET suppressed=1 WHERE id=?"),
    review:db.prepare<[string],{review:number}>("SELECT review FROM portfolio_buyers WHERE id=?"),
    old:db.prepare<[string,string],{kind:BuyerDisposition}>("SELECT kind FROM portfolio_buyer_events WHERE business=? AND event=?"),
    first:db.prepare("INSERT OR IGNORE INTO portfolio_buyer_seen VALUES(?,?,?)"),
    priorIntent:db.prepare("SELECT 1 FROM portfolio_buyer_intents WHERE business=? AND buyer=? LIMIT 1"),
    intent:db.prepare("INSERT OR IGNORE INTO portfolio_buyer_intents VALUES(?,?,?)"),
    event:db.prepare("INSERT INTO portfolio_buyer_events VALUES(?,?,?,?)"),
  };
}
type BuyerStatements=ReturnType<typeof buyerStatements>;
function link(db:Store,keys:string[],q=buyerStatements(db)){
  const ids=[...new Set(keys.flatMap(k=>{const id=q.lookup.get(k)?.buyer;return id?[id]:[];}))];
  if(ids.length>1){
    for(const id of ids)q.flag.run(id);
    // Unseen aliases also point to a held identity until reviewed.
    for(const k of keys)q.insertKey.run(k,ids[0]);
    return {id:ids[0],review:true};
  }
  const id=ids[0]??keys[0];
  if(!ids.length)q.insertBuyer.run(id);
  for(const k of keys)q.insertKey.run(k,id);
  if(keys.some(k=>q.withdrawn.get(k)))q.suppress.run(id);
  return {id,review:!!q.review.get(id)?.review};
}
function recipientKeys(recipient:string){
  const normalized=key(recipient);
  const keys=identityKeys(recipient);
  if(normalized.startsWith("email:")){
    const domain=normalized.slice(normalized.lastIndexOf("@")+1);
    // A domain is used only if a source explicitly linked it to an organisation.
    keys.push(digest("domain:"+domain));
  }
  return keys;
}
type Result={buyer:string;disposition:BuyerDisposition};
function recordInStore(db:Store,business:string,o:Observation,q=buyerStatements(db)):Result {
  if(!business || !Number.isSafeInteger(o.observedAt) || o.observedAt<=0 ||
     typeof o.source!=="string" || !o.source || (o.aliases?.length??0)>50)throw Error("Invalid buyer observation.");
  const keys=[...new Set([o.identity,...(o.aliases??[])].flatMap(identityKeys))];
  const event=hash(JSON.stringify([digest(o.identity),o.source,o.observedAt,o.intentKey??null]));
  const linked=link(db,keys,q);
  if(linked.review)return {buyer:linked.id,disposition:"review"};
  const old=q.old.get(business,event);
  if(old)return {buyer:linked.id,disposition:"replay"};
  const first=!!q.first.run(business,linked.id,o.observedAt).changes;
  const intent=o.intentKey && hash(o.intentKey);
  const priorIntent=intent && !!q.priorIntent.get(business,linked.id);
  const newIntent=intent && !!q.intent.run(business,linked.id,intent).changes;
  const disposition:BuyerDisposition=first?"first":newIntent && priorIntent?"renewed":"repeat";
  q.event.run(business,event,linked.id,disposition);
  return {buyer:linked.id,disposition};
}
// Internal transaction seam for the owning Finder handoff.
export function recordBuyerObservationsInStore(db:Store,business:string,observations:Observation[]):Result[]{
  schema(db);
  const statements=buyerStatements(db);
  return observations.map(o=>recordInStore(db,business,o,statements));
}
export function recordBuyerObservation(business:string,o:Observation):Result {
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>recordInStore(db,business,o)).immediate();
  });
}
// A claim is durable and exclusive. An unknown recipient can be claimed by
// email, and later verified aliases inherit that claim or enter review.
export function claimBuyerContact(business:string,recipient:string):"allowed"|"denied"|"suppressed"|"review"{
  if(!business)throw Error("Business required.");
  const keys=recipientKeys(recipient);
  return operationStore(true,db=>{
    schema(db);
    return db.transaction(()=>{
      const emailKeys=identityKeys(recipient);
      const knownDomain=keys.slice(emailKeys.length).filter(k=>lookup(db,k));
      const linked=link(db,[...emailKeys,...knownDomain]);
      const emailKey=keys[0];
      db.prepare("INSERT OR IGNORE INTO portfolio_buyer_keys VALUES(?,?)").run(emailKey,linked.id);
      if(db.prepare("SELECT 1 FROM portfolio_buyer_withdrawals WHERE key=?").get(emailKey))
        db.prepare("UPDATE portfolio_buyers SET suppressed=1 WHERE id=?").run(linked.id);
      const row=db.prepare<[string],{review:number;suppressed:number;owner:string|null}>(
        "SELECT * FROM portfolio_buyers WHERE id=?").get(linked.id)!;
      if(linked.review || row.review)return "review";
      if(row.suppressed)return "suppressed";
      if(row.owner && row.owner!==business)return "denied";
      if(!row.owner)db.prepare("UPDATE portfolio_buyers SET owner=? WHERE id=?").run(business,linked.id);
      return "allowed";
    }).immediate();
  });
}
export function suppressBuyerContact(identity:string,at=Date.now()){
  const equivalent=identityKeys(identity),k=equivalent[0];
  return operationStore(true,db=>{
    schema(db);
    db.transaction(()=>{
      const withdraw=db.prepare("INSERT OR IGNORE INTO portfolio_buyer_withdrawals VALUES(?,?)");
      for(const key of equivalent)withdraw.run(key,at);
      const ids=recipientKeys(identity).flatMap(key=>{const id=lookup(db,key);return id?[id]:[];});
      for(const id of new Set(ids)){
        db.prepare("INSERT OR IGNORE INTO portfolio_buyer_keys VALUES(?,?)").run(k,id);
        db.prepare("UPDATE portfolio_buyers SET suppressed=1 WHERE id=?").run(id);
      }
    }).immediate();
  });
}
// Aggregate-only view. Business callers receive only their own counts.
export function buyerCounts(business?:string):{firstSeen:number;renewed:number}|{businesses:number;union:number}{
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))
    return business?{firstSeen:0,renewed:0}:{businesses:0,union:0};
  return operationStore(false,db=>{
    const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE name='portfolio_buyer_seen'").get();
    if(!exists)return business?{firstSeen:0,renewed:0}:{businesses:0,union:0};
    if(business){
      const n=db.prepare<[string],{n:number}>("SELECT count(*) n FROM portfolio_buyer_seen s JOIN portfolio_buyers b ON b.id=s.buyer WHERE s.business=? AND b.review=0").get(business)!.n;
      const r=db.prepare<[string],{n:number}>("SELECT count(*) n FROM portfolio_buyer_events e JOIN portfolio_buyers b ON b.id=e.buyer WHERE e.business=? AND e.kind='renewed' AND b.review=0").get(business)!.n;
      return {firstSeen:n,renewed:r};
    }
    return db.prepare<[],{businesses:number;union:number}>(
      "SELECT count(DISTINCT s.business) businesses,count(DISTINCT s.buyer) [union] FROM portfolio_buyer_seen s JOIN portfolio_buyers b ON b.id=s.buyer WHERE b.review=0").get()!;
  });
}
