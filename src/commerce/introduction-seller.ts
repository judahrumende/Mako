import { existsSync } from "node:fs";
import { join } from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import type Database from "better-sqlite3";
import { operationStore } from "./commercial-mandate.js";
import { readSales } from "../sales-store.js";
export type Seller = {businessId:string; copyId:string; seller:string; offerId:string; revision:number; enabled:number};
const table=(db:Database.Database,name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
export function sellerFor(businessId:string):Seller|undefined {
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  return operationStore(false,db=>table(db,"introduction_sellers")?
    JSON.parse((db.prepare<[string],{body:string}>("SELECT body FROM introduction_sellers WHERE businessId=? ORDER BY seq DESC LIMIT 1").get(businessId)?.body)??"null")??undefined:undefined);
}
// Resolve inbound routing only through the current explicit seller binding.
export function introductionSellerRoute(businessId:string,account:string){
  const seller=sellerFor(businessId);
  if(!seller?.enabled || seller.seller!==account)return;
  const copy=copyFor(seller.copyId);
  if(!copy || copy.account!==account || copy.template!==seller.offerId)return;
  return {businessId,brand:copy.brand,offerId:seller.offerId};
}
export function introductionRouteForCopy(copyId:string,account:string){
  if(!existsSync(join(fleetDirectory(),"commercial-operation.db")))return;
  const id=operationStore(false,db=>{
    if(!table(db,"introduction_sellers"))return;
    const ids=db.prepare<[],{businessId:string}>("SELECT DISTINCT businessId FROM introduction_sellers").all();
    return ids.find(r=>{const s=sellerFor(r.businessId);return s?.enabled && s.copyId===copyId && s.seller===account;})?.businessId;
  });
  return id?introductionSellerRoute(id,account):undefined;
}
export function copyFor(copyId:string){
  return readSales(db=>table(db,"business_copies") && table(db,"business_inboxes") ?
    db.prepare<[string],{id:string;brand:string;template:string;account:string}>(`
      SELECT c.id,c.brand,c.template,i.account FROM business_copies c
      JOIN business_inboxes i ON i.copyId=c.id WHERE c.id=?`).get(copyId):undefined);
}
