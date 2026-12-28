// PayPal Orders and Transaction Search are authenticated server-to-server.
// Browser returns never establish payment or settlement.
import {hostEffectDigest,runRuntimeHostEffect} from "../continuity/host-coordinator.js";
type Binding={reference:string;buyer:string;seller:{abn:string};amountCents:number;currency:string;business:string};
type Checkout={binding:Binding;bindingHash:string;sessionId:string|null;paymentId:string|null;sellerAccount:string;mode:string};
type Config={client:string;secret:string;account:string;mode:"test"|"live";base:string};
type State="open"|"authorised"|"captured"|"settled"|"held"|"refunded"|"disputed"|"reversed";
export function paypalConfig(b:Binding):Config{
  const client=process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_CLIENT??"", secret=process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_SECRET??"";
  const account=process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_MERCHANT??"";
  const mode=process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_MODE;
  if(!client || !secret || !/^[A-Z0-9]{13,24}$/.test(account) || process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_ABN!==b.seller.abn ||
    (mode!=="test" && !(mode==="live" && process.env.ARCHIPELAGO_CUSTOMER_PAYPAL_LIVE==="1")))
    throw Error("Customer PayPal is unavailable for this seller.");
  return {client,secret,account,mode,base:mode==="test"?"https://api-m.sandbox.paypal.com":"https://api-m.paypal.com"};
}
async function request(c:Config,path:string,token:string,data?:unknown,id?:string){
  const perform=async()=>{
    const res=await fetch(c.base+path,{method:data===undefined?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",...(id?{"PayPal-Request-Id":id}:{})},
      body:data===undefined?undefined:JSON.stringify(data)});
    if(!res.ok)throw Error("PayPal verification or request failed.");
    return await res.json() as Record<string,any>;
  };
  if(data===undefined)return perform();
  if(!id)throw Error("PayPal write requires a stable request identity.");
  const digest=hostEffectDigest({path,id,data});
  return runRuntimeHostEffect(`paypal:${hostEffectDigest(id)}`,digest,perform);
}
async function authenticated(c:Config){
  const res=await fetch(c.base+"/v1/oauth2/token",{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
    headers:{Authorization:"Basic "+Buffer.from(c.client+":"+c.secret).toString("base64"),
      "Content-Type":"application/x-www-form-urlencoded"},body:"grant_type=client_credentials"});
  if(!res.ok)throw Error("PayPal authentication failed.");
  const data=await res.json() as {access_token?:string};
  if(!data.access_token)throw Error("PayPal authentication failed.");
  return data.access_token;
}
function amount(a:any,currency:string):number{
  if(a?.currency_code!==currency || typeof a.value!=="string" || !/^\d{1,12}\.\d{2}$/.test(a.value))throw Error("Invalid PayPal amount.");
  const n=Number(a.value.replace(".",""));if(!Number.isSafeInteger(n))throw Error("Invalid PayPal amount.");return n;
}
function check(o:Record<string,any>,r:Checkout,c:Config){
  const b=r.binding,u=o.purchase_units?.[0];
  if(!/^[A-Z0-9]{13,24}$/.test(o.id??"") || (r.sessionId && o.id!==r.sessionId) ||
    !Array.isArray(o.purchase_units) || o.purchase_units.length!==1 ||
    u.reference_id!==b.reference || u.custom_id!==r.bindingHash || u.invoice_id!==b.reference ||
    u.payee?.merchant_id!==c.account || amount(u.amount,b.currency)!==b.amountCents ||
    (o.payer?.email_address && o.payer.email_address.toLowerCase()!==b.buyer.toLowerCase()))
    throw Error("PayPal order does not match the accepted order.");
  return u;
}
function approval(o:Record<string,any>,c:Config){
  const link=o.links?.find((l:any)=>l.rel==="approve" || l.rel==="payer-action");
  if(!link?.href)throw Error("PayPal approval link unavailable.");
  const url=new URL(link.href);
  if(url.protocol!=="https:" || url.username || url.password ||
    url.origin!==(c.mode==="test"?"https://www.sandbox.paypal.com":"https://www.paypal.com"))
    throw Error("Invalid PayPal approval link.");
  return url.href;
}
// Transaction Search is available only to the authenticated account with reporting permission.
// Its account number is checked before any order is created.
async function reporting(c:Config,token:string,transactionId?:string,paidAt?:number){
  const now=new Date(),start=new Date(paidAt===undefined?now.getTime()-86400000:paidAt-86400000);
  const q=new URLSearchParams({start_date:start.toISOString(),end_date:new Date(paidAt===undefined?now.getTime():Math.min(now.getTime(),paidAt+86400000)).toISOString(),
    balance_affecting_records_only:"Y",...(transactionId?{transaction_id:transactionId}:{})});
  const result=await request(c,"/v1/reporting/transactions?"+q,token);
  if(result.account_number!==c.account || !Array.isArray(result.transaction_details))
    throw Error("PayPal account does not match the approved seller.");
  return result.transaction_details as Record<string,any>[];
}
export async function createPaypal(r:Checkout,origin:string){
  const c=paypalConfig(r.binding);
  if(c.mode!==r.mode || c.account!==r.sellerAccount)throw Error("PayPal configuration changed.");
  const token=await authenticated(c);await reporting(c,token);
  const b=r.binding;
  const o=await request(c,"/v2/checkout/orders",token,{intent:"CAPTURE",
    purchase_units:[{reference_id:b.reference,custom_id:r.bindingHash,invoice_id:b.reference,
      payee:{merchant_id:c.account},amount:{currency_code:b.currency,value:(b.amountCents/100).toFixed(2)}}],
    payment_source:{paypal:{experience_context:{return_url:origin+"/payment-return",cancel_url:origin+"/payment-return",
      user_action:"PAY_NOW"}}}},r.bindingHash.slice(0,32));
  check(o,r,c);
  return {sessionId:o.id as string,hostedUrl:approval(o,c)};
}
export async function inspectPaypal(r:Checkout):Promise<{state:State;paymentId?:string;balanceId?:string;payment?:Record<string,unknown>}>{
  const c=paypalConfig(r.binding);
  if(c.mode!==r.mode || c.account!==r.sellerAccount || !r.sessionId || !/^[A-Z0-9]{13,24}$/.test(r.sessionId))
    throw Error("PayPal configuration changed.");
  const token=await authenticated(c);await reporting(c,token);
  const path="/v2/checkout/orders/"+r.sessionId;
  let o=await request(c,path,token);
  let u=check(o,r,c);
  if(o.status==="APPROVED"){
    if(!o.payer?.email_address || o.payer.email_address.toLowerCase()!==r.binding.buyer.toLowerCase())
      throw Error("PayPal buyer does not match.");
    // A stable id prevents duplicate capture after a lost response.
    await request(c,path+"/capture",token,{},r.bindingHash.slice(0,28)+"-capture");
    o=await request(c,path,token);u=check(o,r,c);
  }
  if(!o.payer?.email_address || o.payer.email_address.toLowerCase()!==r.binding.buyer.toLowerCase()){
    if(o.status==="CREATED" || o.status==="PAYER_ACTION_REQUIRED")return {state:"open"};
    throw Error("PayPal buyer does not match.");
  }
  const captures=u.payments?.captures??[];
  if(!captures.length)return {state:o.status==="APPROVED"?"authorised":"open"};
  if(captures.length!==1 || !/^[A-Z0-9]{13,24}$/.test(captures[0].id??""))throw Error("Invalid PayPal capture.");
  const id=captures[0].id as string;
  if(r.paymentId && r.paymentId!==id)throw Error("Conflicting PayPal capture.");
  const cap=await request(c,"/v2/payments/captures/"+id,token);
  if(cap.id!==id || amount(cap.amount,r.binding.currency)!==r.binding.amountCents ||
    (cap.payee && cap.payee.merchant_id!==c.account))throw Error("PayPal capture mismatch.");
  if(!["COMPLETED","REFUNDED","PARTIALLY_REFUNDED"].includes(cap.status))return {state:"held",paymentId:id};
  let refunded=0;
  for(const refund of (u.payments?.refunds??[]) as any[]){
    if(!/^[A-Z0-9]{13,24}$/.test(refund.id??""))throw Error("Invalid PayPal refund.");
    const detail=await request(c,"/v2/payments/refunds/"+refund.id,token);
    if(detail.id!==refund.id || detail.status!=="COMPLETED" ||
      !detail.links?.some((l:any)=>l.rel==="up" && l.href===c.base+"/v2/payments/captures/"+id))
      throw Error("PayPal refund mismatch.");
    refunded+=amount(detail.amount,r.binding.currency);
  }
  if(refunded>r.binding.amountCents || (cap.status==="REFUNDED" && refunded!==r.binding.amountCents) ||
    (cap.status==="PARTIALLY_REFUNDED" && !refunded))throw Error("PayPal refund evidence incomplete.");
  const paidAt=Date.parse(cap.create_time);
  if(!Number.isSafeInteger(paidAt) || paidAt> Date.now())throw Error("Invalid PayPal capture time.");
  // Search the capture day, including for older orders.
  const entries=await reporting(c,token,id,paidAt);
  const matches=entries.map(e=>e.transaction_info).filter(t=>t?.transaction_id===id && t.transaction_status==="S" &&
    t.invoice_id===r.binding.reference && amount(t.transaction_amount,r.binding.currency)===r.binding.amountCents);
  if(matches.length!==1)return {state:"held",paymentId:id};
  const t=matches[0];
  if(!Number.isSafeInteger(paidAt))throw Error("Invalid PayPal capture time.");
  const fee=t.fee_amount?Math.abs(amount({...t.fee_amount,value:String(t.fee_amount.value).replace(/^-/, "")},r.binding.currency)):null;
  return {state:refunded?"refunded":"settled",paymentId:id,balanceId:id,
    payment:{chargeId:id,paidAt,refundedCents:refunded,feeCents:fee,settlementAvailable:true}};
}
