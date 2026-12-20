import library from "./business-library.json" with {type:"json"};
import {products} from "./products/index.js";
import {allServices as services} from "./service-catalog.js";
import {auditOfferVersions} from "../sales-store.js";
import type {AuditVersion} from "../sales-demand.js";

export const businessTemplates=library;
export type PlanSettings={template:string; brand:string; audience?:string; market?:string; voice?:string};
function label(value:string){
  if(typeof value!=="string" || !/^[\p{L}\p{N}][\p{L}\p{N} .&'’(),+\-]{0,89}$/u.test(value.trim()))
    throw Error("Use a short plain label.");
  return value.trim();
}
export function renderBusinessPlan(settings:PlanSettings,version:AuditVersion="standard"){
  const t=library.find(t=>t.id===settings.template);
  if(!t)throw Error("Unknown template.");
  const brand=label(settings.brand), audience=label(settings.audience||t.buyer);
  const market=label(settings.market||"Worldwide"), voice=label(settings.voice||"clear and concise");
  const service=services.find(s=>s.id===t.id);
  const product=products.get(t.id);
  const audit=t.id==="supplier-audit"?auditOfferVersions[version]:undefined;
  const supported=!!(service||audit);
  const cents=service?.priceCents??audit?.amountCents??(t.price??0)*100;
  const price="A$"+(cents/100).toFixed(2);
  const terms=audit?"Maximum "+audit.rowLimit+" rows per export under the selected audit tier.":service?service.inputGuide+" Maximum 64 KiB.":t.channel;
  return {
    version:product?2:1, template:t.id, business:t.name,brand,audience,market,voice,
    mode:product?"Private until approved · direct download":supported?"Existing workflow, subject to active approvals":"Private validation only. No live sales or delivery adapter.",
    ...(service && product ? {launch:[
      "Sell one "+service.name+" at "+price+" per order. "+service.scope,
      "Use Settings → Approved services to confirm this download and its price. Check seller details, the approved inbox and the buyer delivery address.",
      "Run business_plan sample for "+t.id+" and inspect the file against the offer before inviting orders.",
      "Readiness · check business_plan readiness before publishing. Confirm the public page from another device and test its enquiry link.",
      "Use /services/"+t.id+" in English or prefix the path with /es, /fr or /pt for Spanish, French or Portuguese. Keep AUD pricing and confirm the delivery language. For a named copy, route an actual enquiry using the brand in brackets followed by a request for "+service.keywords[0]+".",
      "Acquisition · use one permitted channel where the target buyer has requested help. Record the dated request, source and permission. Stop on opt-out. No buyer list sharing.",
      "Draft listing · "+service.name+" · "+price+". "+service.scope+" Request a quote before sending any material.",
      "Collect only authorised input. "+service.inputGuide,
      "Check the exact reply line “I accept "+t.id+" AUD $"+(cents/100).toFixed(2)+"” and review the submitted input before issuing the invoice.",
      "Provide the private download link with the invoice. Match the full bank deposit to its unique reference. The scheduler generates and verifies the file and checks settlement on release.",
      "Record delivery costs and explicit buyer acceptance. Recheck the order on a correction or reversal. Never record a payout using the invoice alone."
    ],example:product.example,scope:service.scope,
      expansion:"Original concept · "+t.output+". Channel · "+t.channel+". Validate separately before promising any wider service."}:{}),
    offer:brand+" offers "+audience+" in "+market+" "+(product?service!.name+". "+service!.scope:t.output+"."),
    terms,price:price+(supported?" under approved terms":" research assumption before costs"),
    preparation:[
      "Manager · verify the buyer problem against a dated source. Record why this audience needs the offer and identify a free alternative.",
      "Research · compare three competing offers for "+audience+". Record scope, price, complaints and verified purchases separately.",
      "Creative · use a distinct name, licensed visual assets, two colours and a "+voice+" tone. Check name conflicts. Keep the approved seller identity.",
      product?"Production · "+product.inputGuide:"Production · collect "+t.inputs+". Use invented non-customer inputs for a private demonstration.",
      product?"Build · run the "+t.id+" generator on the exact approved input. Keep the order reference with the original file.":t.build,
      "Acceptance test · "+(product?"Check the downloaded file against the quote. "+service!.scope:t.check),
      "Review · "+t.review
    ],
    plans:{
      A:{when:"Start with verified demand and no new spend.",action:product?"Show the "+service!.name+" sample to "+audience+" through an approved channel. Quote only the download.":t.a,measure:"Record eligible views, explicit enquiries, accepted quotes and cleared sales. Count each organisation once."},
      B:{when:"After 48 hours and 20 qualified views with no enquiries, test a different route.",action:(product?"Private research only. ":"")+t.b,measure:"Keep the price fixed and record any audience or sample changes. Compare the next 20 relevant views against A using enquiry rate."},
      C:{when:"If B also fails or three buyers report the same objection, prototype a different package privately.",action:(product?"Private research only. ":"")+t.c,measure:"Show a clearly scoped sample to five willing evaluators. Record specific objections. Obtain fresh terms before changing a live offer."},
      D:{when:"If demand remains absent, contribution is negative or obligations are unresolved.",action:"Stop expansion. Protect active orders, resolve corrections and document the failed assumption. Follow existing retirement rules.",measure:"Retry only with new evidence and a changed hypothesis. Never carry buyer lists or funds to a successor."}
    },
    handoff:[
      "Chief · compare at 24, 48 and 72 hours. If reach is insufficient, record inconclusive results. Log a baseline, one change, elapsed time and measured outcome.",
      "Sales · "+(product?"Direct buyer catalogue":t.channel)+". Use only authorised channels, permission and exact approved messages. A draft is never publication authority.",
      supported?"Match the scoped quote, approved inputs and exact active payment before production. Verify the output and recheck payment before release.":"Keep all work private until permissions, rights, fulfilment, settlement and reversal handling are verified.",
      "Operations · "+(t.maintenance??"Recheck terms, price, deadlines and service permissions on each new order."),
      "Support · resolve defects against the original order. Record delivery separately from customer acceptance. Stop distribution on reversal.",
      "Finance · begin with zero new spending authority. Confirm receipts less tax, refunds, fees, labour and allocated costs. Keep unknowns pending. Record owner payouts separately.",
      "Judge · retain profitable work only on verified evidence. Report the best measured result and limiting constraint. Never change the target, discard failures or count projected sales."
    ],
    records:[
      "Experiment log · copy ID, date, hypothesis, audience, channel, sample version, eligible reach, replies, objections, paid orders and next decision.",
      "Delivery log · copy ID, order reference, input permission, version, checks performed, reviewer, release time, acceptance and open corrections.",
      "Contribution · cleared receipts less reversals, tax and attributable costs. Record cost evidence and outstanding obligations with each order. Keep shared costs separate.",
      "Spend request · item, free alternative, expected benefit, maximum loss, measurement date and stop condition. Wait for approval.",
      "Recovery · preserve the original target. Record the gap, limiting factor, best verified outcome, proposed fix and evidence that would disprove it."
    ],
    isolation:"Use only this copy’s assigned leads, records, assets and transaction references. Share general lessons without buyer data. No cross-funding or automatic transfers.",
    research:t.source
  };
}
