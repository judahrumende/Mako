import {createHash} from "node:crypto";
import type {EtsyCredentials} from "./etsy-api.js";

type Row=Record<string,unknown>;
const positive=(n:unknown):n is number=>typeof n==="number" && Number.isSafeInteger(n) && n>0;
const nonnegative=(n:unknown):n is number=>typeof n==="number" && Number.isSafeInteger(n) && n>=0;
const object=(v:unknown):v is Row=>!!v && typeof v==="object" && !Array.isArray(v);
const money=(v:unknown):number|null=>object(v) && v.currency_code==="AUD" && v.divisor===100 &&
  nonnegative(v.amount)?v.amount:null;
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");

export type EtsyPurchase={state:"review"|"held"}|{
  state:"settled"|"refunded"; paymentId:string; buyerId:number; paidAt:number;
  revision:number; grossCents:number; refundedCents:number; feeCents:number; netCents:number; evidence:string
};

// Only the exact single digital edition is supported. A mixed basket, discount,
// unposted payment, foreign currency or incomplete response needs review.
export async function inspectEtsyPurchase(c:EtsyCredentials,
  expected:{listingId:number;priceCents:number;receiptId:number}, transport:typeof fetch=fetch):Promise<EtsyPurchase>{
  const {listingId,priceCents,receiptId}=expected;
  if(![c.shopId,c.userId,listingId,priceCents,receiptId].every(positive))return {state:"review"};
  const get=async(path:string)=>{
    const r=await transport("https://api.etsy.com/v3/application/shops/"+c.shopId+path,{
      method:"GET",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{"x-api-key":c.keystring+":"+c.sharedSecret,Authorization:"Bearer "+c.accessToken}});
    if(!r.ok)throw Error("Etsy evidence unavailable.");
    return await r.json() as unknown;
  };
  const r=await get("/receipts/"+receiptId);
  if(!object(r) || r.receipt_id!==receiptId || r.seller_user_id!==c.userId ||
    !positive(r.buyer_user_id) || r.buyer_user_id===c.userId ||
    !Array.isArray(r.transactions) || r.transactions.length!==1 || !Array.isArray(r.refunds) ||
    money(r.total_price)!==priceCents || money(r.grandtotal)!==priceCents || money(r.discount_amt)!==0)
    return {state:"review"};
  const tx=r.transactions[0] as unknown;
  if(!object(tx) || !positive(tx.transaction_id) || tx.receipt_id!==receiptId ||
    tx.listing_id!==listingId || tx.seller_user_id!==c.userId || tx.buyer_user_id!==r.buyer_user_id ||
    tx.is_digital!==true || tx.quantity!==1 || money(tx.price)!==priceCents)
    return {state:"review"};
  if(!positive(tx.paid_timestamp) || tx.paid_timestamp*1000>Date.now())return {state:"held"};
  const rows=await get("/receipts/"+receiptId+"/payments");
  if(!object(rows) || rows.count!==1 || !Array.isArray(rows.results) || rows.results.length!==1)
    return {state:"held"};
  const p=rows.results[0] as unknown;
  if(!object(p) || !positive(p.payment_id) || p.shop_id!==c.shopId || p.receipt_id!==receiptId ||
    p.buyer_user_id!==r.buyer_user_id || p.shop_currency!=="AUD" ||
    money(p.amount_gross)!==priceCents || !Array.isArray(p.payment_adjustments))return {state:"review"};
  if(String(p.status).toLowerCase()!=="settled" ||
    (!r.is_paid && !r.refunds.length) || !["paid","completed","fully refunded","partially refunded"].includes(String(r.status)))
    return {state:"held"};
  const posted=money(p.posted_gross),fees=money(p.posted_fees),net=money(p.posted_net);
  if(posted!==priceCents || fees===null || net===null || posted-fees!==net)return {state:"held"};
  const adjusted=money(p.adjusted_gross);
  const hasAdjustment=!!r.refunds.length || !!p.payment_adjustments.length ||
    ["fully refunded","partially refunded"].includes(String(r.status));
  if(hasAdjustment && (adjusted===null || adjusted>=priceCents))return {state:"review"};
  const refunded=hasAdjustment?priceCents-adjusted!:0;
  if(!hasAdjustment && adjusted!==null && adjusted!==priceCents)return {state:"review"};
  const finalFees=hasAdjustment?money(p.adjusted_fees):fees;
  const finalNet=hasAdjustment?money(p.adjusted_net):net;
  if(finalFees===null || finalNet===null || priceCents-refunded-finalFees!==finalNet)return {state:"review"};
  const revision=Math.max(Number(r.updated_timestamp)||0,Number(p.updated_timestamp)||0,
    Number(r.update_timestamp)||0,Number(p.update_timestamp)||0);
  if(!positive(revision) || revision*1000>Date.now())return {state:"review"};
  return {state:refunded?"refunded":"settled",paymentId:String(p.payment_id),buyerId:r.buyer_user_id,
    paidAt:tx.paid_timestamp*1000,revision,grossCents:priceCents,refundedCents:refunded,
    feeCents:finalFees,netCents:finalNet,evidence:hash([receiptId,listingId,p.payment_id,revision,refunded,finalFees,finalNet])};
}
