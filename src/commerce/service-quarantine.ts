import type Database from "better-sqlite3";

// Quarantine is separate from order history: existing obligations remain
// recorded while new offers and releases for the affected service stop.
export function assertServiceAvailable(db:Database.Database,serviceId:string){
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='service_quarantines'").get() &&
    db.prepare("SELECT 1 FROM service_quarantines WHERE serviceId=?").get(serviceId))
    throw Error("This service requires review before further offers or releases.");
}
export function quarantineService(db:Database.Database,serviceId:string,reference:string,reason:string){
  db.exec(`CREATE TABLE IF NOT EXISTS service_quarantines(
    serviceId TEXT PRIMARY KEY,reference TEXT NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL)`);
  db.prepare("INSERT OR IGNORE INTO service_quarantines VALUES(?,?,?,?)").run(serviceId,reference,reason,Date.now());
}
