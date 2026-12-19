import { communicationMandate } from "./communication-mandate.js";
import { operationStore } from "./commercial-mandate.js";
import { salesText, salesEmail } from "../sales-store.js";

type ChannelDecision = {
  businessId: string; seller: string; offerId: string; revision: number;
  lawfulBasis: string; platformBasis: string; expiresAt: number; enabled: boolean; at: number;
};
function rows(db: import("better-sqlite3").Database): ChannelDecision[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='communication_channels'").get()) return [];
  return (db.prepare("SELECT body FROM communication_channels ORDER BY id").all() as {body:string}[])
    .map(r=>JSON.parse(r.body));
}
// Owner records the jurisdiction and applicable provider rules for a specific
// standing scope. This does not establish recipient permission.
export function decideCommunicationChannel(input: Record<string,unknown>) {
  if (input.approved !== true) throw Error("Confirm the legal and platform review.");
  const seller = salesEmail(input.seller);
  const businessId = salesText(input.businessId,"a Business ID",128);
  const offerId = salesText(input.offerId,"an offer ID",128);
  const mandate = communicationMandate().scopes.find(s=>s.businessId===businessId && s.seller===seller);
  if (!mandate?.enabled || mandate.scope.offerId!==offerId || mandate.revision!==input.revision)
    throw Error("Review the current standing scope first.");
  const lawfulBasis = salesText(input.lawfulBasis,"the jurisdiction and lawful basis",600);
  const platformBasis = salesText(input.platformBasis,"the platform rules and evidence",600);
  const expiresAt = Number(input.expiresAt);
  if (!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now() || expiresAt>mandate.scope.expiresAt)
    throw Error("Choose a review expiry within the standing scope.");
  return operationStore(true,db=>db.transaction(()=>{
    db.exec("CREATE TABLE IF NOT EXISTS communication_channels(id INTEGER PRIMARY KEY,body TEXT NOT NULL)");
    const row:ChannelDecision={businessId,seller,offerId,revision:mandate.revision,lawfulBasis,platformBasis,
      expiresAt,enabled:true,at:Date.now()};
    db.prepare("INSERT INTO communication_channels(body) VALUES(?)").run(JSON.stringify(row));
    return row;
  }).immediate());
}
export function revokeCommunicationChannel(businessId:unknown,sellerInput:unknown) {
  const seller=salesEmail(sellerInput);
  return operationStore(true,db=>db.transaction(()=>{
    db.exec("CREATE TABLE IF NOT EXISTS communication_channels(id INTEGER PRIMARY KEY,body TEXT NOT NULL)");
    const prior=rows(db).filter(r=>r.businessId===businessId && r.seller===seller).at(-1);
    if (!prior?.enabled) throw Error("No channel review to revoke.");
    const row={...prior,enabled:false,at:Date.now()};
    db.prepare("INSERT INTO communication_channels(body) VALUES(?)").run(JSON.stringify(row));
    return row;
  }).immediate());
}
export function communicationChannels() {
  const mandate=communicationMandate();
  if (!mandate.history.length) return [];
  return operationStore(false,rows);
}
export function channelEligibility(businessId:string,seller:string,offerId:string,revision:number,now=Date.now()) {
  const row=communicationChannels().filter(r=>r.businessId===businessId && r.seller===seller).at(-1);
  const valid=!!row && row.enabled && row.offerId===offerId && row.revision===revision && row.expiresAt>now &&
    !!row.lawfulBasis && !!row.platformBasis;
  return {lawful:valid,platformAllowed:valid};
}
