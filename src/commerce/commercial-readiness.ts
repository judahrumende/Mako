import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { readFinanceDatabase } from "../manual-finance.js";
import { salesSearchStatus } from "../sales.js";
import { mailStatus } from "../sales-mail.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { operationStore } from "./commercial-store.js";
import { serviceMandate } from "./service-mandate.js";

const lifetime = 7 * 86_400_000;
const ids = ["seller","receiving","delivery","acquisition"] as const;
type ReadinessId = typeof ids[number];
type Status = "configured" | "verified" | "blocked" | "unknown";
type Evidence = { binding:string; scope:string; source:string; observedAt:number; expiresAt:number };
type Item = { id:ReadinessId; status:Status; scope:string; reason:string; binding:string; evidence:Omit<Evidence,"binding">|null };

function fingerprint(value:unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function scopes(): Record<ReadinessId,{ scope:string; value:unknown; blocker:string|null }> {
  const finance=readFinanceDatabase(db=>({
    seller:db.prepare("SELECT name,abn,contact,gst FROM business_identity WHERE id=1").get() as
      {name:string;abn:string;contact:string;gst:string}|undefined,
    bank:db.prepare("SELECT name,bsb,accountNumber FROM bank_details WHERE id=1").get() as
      {name:string;bsb:string;accountNumber:string}|undefined,
  }));
  const search=salesSearchStatus(), test=search.demandTest, business=businessSalesStatus(), mail=mailStatus();
  const address=business.connected ? business.mailboxActive ? business.email : null : mail.connected ? mail.email : null;
  const catalogue=serviceMandate();
  const channelReady=!!test && !test.automatic && !test.blocker &&
    ["introductions","partners","buyer-requests","inbound"].includes(test.channel) &&
    (!["partners","buyer-requests"].includes(test.channel) || (search.configured && search.enabled)) && !!address;
  return {
    seller:{scope:finance?.seller?.name ?? "No saved legal seller",value:finance?.seller ?? null,
      blocker:finance?.seller ? null : "Save the legal seller and invoice tax treatment."},
    receiving:{scope:finance?.bank ? "Bank account · "+finance.bank.name : "No receiving account",
      value:finance?.bank ?? null,blocker:finance?.bank ? null : "Save the receiving account in Finance."},
    delivery:{scope:test && !test.serviceId ? "Supplier audit · AUD 299" :
      catalogue.ids.length ? "Services · "+catalogue.ids.join(", ") : "No approved services",
      value:test && !test.serviceId ? ["supplier-audit",test.offerVersion] : catalogue,
      blocker:test && !test.serviceId || catalogue.ids.length && test?.serviceId==="service-template" ?
        null : "Approve a deliverable matching the demand test."},
    acquisition:{scope:test ? test.channel+" · test "+test.id : "No active demand test",
      value:[test?.id,test?.channel,test?.hypothesis,test?.market,test?.serviceId,address,search.enabled,search.configured],
      blocker:channelReady ? null : "Approve an active permitted demand test and connect its sales route."},
  };
}

function evidenceRows(): Partial<Record<ReadinessId,Evidence>> {
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return {};
  return operationStore(false,db=>{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='commercial_readiness'").get())return {};
    return Object.fromEntries(db.prepare<[],Evidence & {id:ReadinessId}>(
      "SELECT id,binding,scope,source,observedAt,expiresAt FROM commercial_readiness ORDER BY sequence").all().map(r=>[r.id,r]));
  });
}

export function commercialReadiness(now=Date.now()) {
  if(!Number.isSafeInteger(now) || now<0)throw Error("Invalid readiness time.");
  let items:Item[];
  try{
    const current=scopes(), saved=evidenceRows();
    items=ids.map(id=>{
      const s=current[id], binding=fingerprint([id,s.value]), row=saved[id];
      const evidence=row && row.binding===binding && row.observedAt<=now && row.expiresAt>now
        ? {scope:row.scope,source:row.source,observedAt:row.observedAt,expiresAt:row.expiresAt} : null;
      const status:Status=s.blocker ? "blocked" : evidence ? "verified" : "configured";
      return {id,scope:s.scope,binding,status,evidence,reason:s.blocker ??
        (evidence ? "Owner reviewed the stated evidence." : "Owner evidence is missing, expired or the scope changed.")};
    });
  }catch{
    items=ids.map(id=>({id,scope:"Unavailable",binding:"",status:"unknown",evidence:null,
      reason:"Readiness evidence could not be checked."}));
  }
  return {ready:items.every(i=>i.status==="verified"),items};
}

// A dated Owner statement documents capability and authority. It does not
// establish a provider payment, buyer consent, or settled revenue.
export function confirmCommercialReadiness(id:ReadinessId, source:string, confirmed:boolean, now=Date.now(), expectedBinding?:string) {
  if(!ids.includes(id) || confirmed!==true || typeof source!=="string" || !source.trim() ||
     source.trim().length>500 || /[\x00-\x1f\x7f]/.test(source) || !Number.isSafeInteger(now) || now<0)
    throw Error("Confirm the dated readiness evidence.");
  const item=commercialReadiness(now).items.find(i=>i.id===id)!;
  if(!["configured","verified"].includes(item.status) || (expectedBinding!==undefined && item.binding!==expectedBinding))
    throw Error("Readiness changed. Review the current scope.");
  operationStore(true,db=>db.transaction(()=>{
    db.exec(`CREATE TABLE IF NOT EXISTS commercial_readiness (
      sequence INTEGER PRIMARY KEY, id TEXT NOT NULL, binding TEXT NOT NULL, scope TEXT NOT NULL,
      source TEXT NOT NULL, observedAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL)`);
    db.prepare(`INSERT INTO commercial_readiness(id,binding,scope,source,observedAt,expiresAt) VALUES(?,?,?,?,?,?)`)
      .run(id,item.binding,item.scope,source.trim(),now,now+lifetime);
  }).immediate());
}
