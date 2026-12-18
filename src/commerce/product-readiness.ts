import { readFinanceDatabase } from "../manual-finance.js";
import { withSales } from "../sales-store.js";
import { demandStore } from "../sales-demand.js";
import { mailStatus } from "../sales-mail.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { commercialChecks, commercialEnabled } from "./commercial-mandate.js";
import { approvedServiceIds } from "./service-mandate.js";
import { rankServices, serviceSignals } from "./service-discovery.js";
import { productServices } from "./products/index.js";
import { runningDeliveryOrigin } from "../dashboard/service-delivery.js";

// Only return the next checks. Do not expose account details, private buyer
// material, access tokens or an unverified public hostname to a model.
export function productReadiness(id:string) {
  const offer=productServices.find(s=>s.id===id);
  if(!offer)throw Error("Choose one of the 50 downloadable product templates.");
  const {blockers}=commercialChecks();
  if(!readFinanceDatabase(db=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='business_identity'").get() &&
    db.prepare("SELECT 1 FROM business_identity").get()))blockers.push("Confirm seller identity in Finance.");
  const allowed=approvedServiceIds();
  if(!allowed.includes(id))blockers.push("Approve "+offer.name+" and its price in Settings.");
  if(!commercialEnabled())blockers.push("Check the operating mandate and enable commercial reviews.");
  const test=withSales(db=>demandStore(db).current());
  if(!test||test.blocker)blockers.push("Review the active Sales test.");
  const tools=businessSalesStatus();
  const inbox=tools.connected ? (tools.mailboxActive ? tools.email : null) : mailStatus().email;
  if(!inbox)blockers.push("Connect the authorised sales inbox.");
  if(!runningDeliveryOrigin())blockers.push("Configure and start the isolated buyer listener.");
  if(!inbox || process.env.ARCHIPELAGO_PUBLIC_SALES_EMAIL!==inbox)
    blockers.push("Confirm the connected sales address for public enquiries.");
  const ranking=allowed.includes(id)?rankServices([id],serviceSignals([id]))[0]:null;
  if(ranking && ranking.score<0)blockers.push(ranking.reason);
  return {template:id,offer:offer.name,scope:offer.scope,priceCents:offer.priceCents,
    buyerPath:"/services/"+id,localSample:"/api/commercial-operation/example/"+id,blockers,ranking,
    externalReachability:"Unverified. Check the public buyer URL separately.",
    ownerActions:["Qualify enquiries and approve exact messages","Confirm accepted input and invoice","Share invoice and private link","Match cleared bank deposit","Record cost and buyer acceptance"]};
}
