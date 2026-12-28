import {createHash} from "node:crypto";
import type Database from "better-sqlite3";
import type {ProspectEvidence} from "./prospect-qualification.js";
import {qualifyProspect} from "./prospect-qualification.js";
import type {BuyerDisposition} from "./portfolio-buyers.js";

type Store=Database.Database;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export type AcquisitionOrigin={sourceId:string};

// The ledger records evidence admission time. Source observation time remains
// separate and controls freshness. Replays of the same evidence have one ID.
export function acquisitionSchema(db:Store){
  db.exec(`CREATE TABLE IF NOT EXISTS acquisition_observations(
    event TEXT PRIMARY KEY,business TEXT NOT NULL,buyer TEXT NOT NULL,at INTEGER NOT NULL,
    sourceId TEXT NOT NULL,disposition TEXT NOT NULL,relevant INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS acquisition_day ON acquisition_observations(at,business);
    CREATE INDEX IF NOT EXISTS acquisition_business ON acquisition_observations(business,at);
    CREATE TABLE IF NOT EXISTS acquisition_first(
      business TEXT NOT NULL,buyer TEXT NOT NULL,at INTEGER NOT NULL,
      PRIMARY KEY(business,buyer));
    CREATE INDEX IF NOT EXISTS acquisition_first_day ON acquisition_first(at,business,buyer);
    CREATE INDEX IF NOT EXISTS acquisition_first_buyer ON acquisition_first(buyer,at);
    CREATE TABLE IF NOT EXISTS acquisition_migrations(version INTEGER PRIMARY KEY);`);
  if(db.prepare("SELECT 1 FROM acquisition_migrations WHERE version=1").get())return;
  db.transaction(()=>{
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='finder_handoffs'").get()){
      // Older handoffs have no admission timestamp. Preserve their source time
      // as the best available historical evidence and never credit them again.
      for(const r of db.prepare<[],{businessId:string;identity:string;evidence:string}>(
        "SELECT businessId,identity,evidence FROM finder_handoffs").iterate()){
        const p=JSON.parse(r.evidence) as ProspectEvidence;
        if(Number.isSafeInteger(p.observedAt) && p.observedAt>0)
          {
          const seen=db.prepare<[string,string],{firstAt:number}>(
            "SELECT firstAt FROM portfolio_buyer_seen WHERE business=? AND buyer=?").get(r.businessId,r.identity);
          recordAcquisition(db,r.businessId,r.identity,p,"first",seen?.firstAt??p.observedAt,{sourceId:p.sourceKind??"legacy"});
        }
      }
    }
    db.prepare("INSERT OR IGNORE INTO acquisition_migrations VALUES(1)").run();
  }).immediate();
}
// Statements are reused for all observations in the owning transaction.
function acquisitionStatements(db:Store){
  return {
    observation:db.prepare("INSERT OR IGNORE INTO acquisition_observations VALUES(?,?,?,?,?,?,?)"),
    first:db.prepare(`INSERT INTO acquisition_first VALUES(?,?,?)
      ON CONFLICT(business,buyer) DO UPDATE SET at=min(at,excluded.at)`)
  };
}
const statements=new WeakMap<Store,ReturnType<typeof acquisitionStatements>>();
function acquisitionQueries(db:Store){
  let q=statements.get(db);
  if(!q){q=acquisitionStatements(db);statements.set(db,q);}
  return q;
}
export function acquisitionEventId(business:string,buyer:string,p:ProspectEvidence){
  return hash(JSON.stringify([business,buyer,p.source,p.observedAt,p.intentKey??null]));
}
export function recordAcquisition(db:Store,business:string,buyer:string,p:ProspectEvidence,
  disposition:BuyerDisposition,at:number,origin?:AcquisitionOrigin){
  const event=acquisitionEventId(business,buyer,p);
  const q=qualifyProspect(p,at);
  const relevant=disposition!=="review" && p.fitEvidence==="supported" && !!p.offerId &&
    (q.state==="qualified" || q.state==="watch");
  const queries=acquisitionQueries(db);
  const inserted=queries.observation
    .run(event,business,buyer,at,origin?.sourceId??p.sourceKind??"direct",disposition,+relevant).changes;
  if(inserted && relevant)queries.first.run(business,buyer,at);
}
