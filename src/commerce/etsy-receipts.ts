import type {EtsyCredentials} from "./etsy-api.js";

// Bounded seller-approved quantity. Never assign a whole multi-item
// payment to one business or infer a deposit from marketplace activity.
export async function etsyReceipt(c:EtsyCredentials,listing:number,priceCents:number,transport=fetch,quantity=1){
  const get=async(path:string)=>{
    const r=await transport("https://api.etsy.com/v3/application/shops/"+c.shopId+path,{
      headers:{"x-api-key":c.keystring+":"+c.sharedSecret,Authorization:"Bearer "+c.accessToken},
      redirect:"error",signal:AbortSignal.timeout(20000)});
    if(!r.ok)throw Error("Etsy receipt unavailable.");
    return await r.json() as Record<string,unknown>;
  };
  const exactAud=(v:unknown,cents:number)=>{
    const m=v as Record<string,unknown>|undefined;
    return m?.currency_code==="AUD" && m.divisor===100 && m.amount===cents;
  };
  const list=await get("/listings/"+listing+"/transactions?limit=11");
  if(!Array.isArray(list.results))throw Error("Invalid transaction response.");
  if(list.count===0&&!list.results.length)return {state:"no-sale"} as const;
  if(list.count!==list.results.length || list.results.length>quantity || quantity>10)
    return {state:"review"} as const;
  const seen=new Set<number>(),receipts=new Set<number>();
  let units=0,paid=0,adjusted=0,pending=0;
  for(const tx of list.results){
    if(!Number.isSafeInteger(tx.receipt_id)||tx.receipt_id<1||receipts.has(tx.receipt_id)||
       !Number.isSafeInteger(tx.transaction_id)||tx.transaction_id<1||seen.has(tx.transaction_id)||
       tx.listing_id!==listing||tx.seller_user_id!==c.userId||tx.is_digital!==true||
       !Number.isSafeInteger(tx.quantity)||tx.quantity<1||(units+=tx.quantity)>quantity)
      return {state:"review"} as const;
    seen.add(tx.transaction_id);
    receipts.add(tx.receipt_id);
    const r=await get("/receipts/"+tx.receipt_id);
  if(r.receipt_id!==tx.receipt_id || r.seller_user_id!==c.userId || !Array.isArray(r.refunds))return {state:"review"} as const;
  if(r.refunds.length || ["canceled","fully refunded","partially refunded"].includes(String(r.status)))
    {adjusted+=tx.quantity;continue;}
  if(r.is_paid!==true || !["paid","completed"].includes(String(r.status))){pending+=tx.quantity;continue;}
  const rows=r.transactions;
  if(!Array.isArray(rows)||rows.length!==1||rows[0].transaction_id!==tx.transaction_id ||
    rows[0].listing_id!==listing || rows[0].receipt_id!==r.receipt_id || rows[0].seller_user_id!==c.userId ||
    rows[0].is_digital!==true || rows[0].quantity!==tx.quantity || !exactAud(rows[0].price,priceCents) ||
    !exactAud(r.total_price,priceCents*tx.quantity) || !exactAud(r.discount_amt,0))return {state:"review"} as const;
    paid+=tx.quantity;
  }
  const state=adjusted?"reversed-or-adjusted":pending?"pending":"paid-on-etsy";
  return {state,...(paid?{grossAudCents:paid*priceCents}:{}),...(quantity>1?{paid,adjusted,pending}:{})};
}
