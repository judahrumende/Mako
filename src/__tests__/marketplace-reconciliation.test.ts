import {createHash} from "node:crypto";
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {inspectEtsyPurchase} from "../commerce/marketplace-reconciliation.js";
import {marketplaceBindingPreview,bindMarketplace,approveMarketplacePurchase,syncMarketplace,
  marketplaceDeliveryAllowed,recordMarketplacePayout,recordMarketplacePayoutHold,marketplaceStatus} from "../commerce/marketplace-store.js";
import {readCustomerPaymentLedger} from "../commerce/customer-payment-ledger.js";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance,readFinanceOverview} from "../manual-finance.js";
import {decideOperation} from "../commerce/commercial-mandate.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {requestEtsy,reviewEtsy,setEtsyLive,etsyTick} from "../commerce/etsy-publisher.js";
import {allServices,fulfilService} from "../commerce/service-catalog.js";
import {saveBusinessCopy} from "../commerce/business-copies.js";
import {withSales} from "../sales-store.js";
import {demandStore} from "../sales-demand.js";

const sha=(v:string|Buffer)=>createHash("sha256").update(v).digest("hex");
const serviceId="pet-portraits",sellerInput="Floppy|dog|#997529";
const money=(amount:number)=>({amount,divisor:100,currency_code:"AUD"});
const session={userId:1,shopId:2,keystring:"key",sharedSecret:"secret",accessToken:"1.fixture",
  refreshToken:"1.offline",redirectUri:"https://example.invalid/auth",expiresAt:Date.now()+3600000};
const price=allServices.find(s=>s.id===serviceId)!.priceCents;
const baseTime=Math.floor(Date.now()/1000);
let home:string;
beforeEach(async()=>{
  home=mkdtempSync(join(tmpdir(),"marketplace-reconcile-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE",undefined);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
function receipt(id:number,refunded=false){
  return {receipt_id:id,seller_user_id:1,buyer_user_id:id+100,is_paid:true,
    status:refunded?"partially refunded":"paid",refunds:refunded?[{id:1}]:[],
    total_price:money(price),grandtotal:money(price),discount_amt:money(0),
    updated_timestamp:baseTime-(refunded?1:10),
    transactions:[{transaction_id:id+200,receipt_id:id,listing_id:id===103?99:4,seller_user_id:1,
      buyer_user_id:id+100,is_digital:true,quantity:1,price:money(price),paid_timestamp:baseTime-60}]};
}
function payment(id:number,held=false,refunded=false){
  return {payment_id:id+300,shop_id:2,receipt_id:id,buyer_user_id:id+100,shop_currency:"AUD",
    status:held?"authed":"settled",amount_gross:money(price),posted_gross:money(price),
    posted_fees:money(100),posted_net:money(price-100),payment_adjustments:refunded?[{}]:[],
    ...(refunded?{adjusted_gross:money(price-200),adjusted_fees:money(90),adjusted_net:money(price-290)}:{})};
}
it("rejects a different edition and holds an unposted payment",async()=>{
  const read:typeof fetch=async url=>{
    const path=new URL(String(url)).pathname;
    if(path.endsWith("/payments"))return Response.json({count:1,results:[payment(101,true)]});
    return Response.json(receipt(path.endsWith("/103")?103:101));
  };
  expect(await inspectEtsyPurchase(session,{listingId:4,priceCents:price,receiptId:103},read)).toEqual({state:"review"});
  expect(await inspectEtsyPurchase(session,{listingId:4,priceCents:price,receiptId:101},read)).toEqual({state:"held"});
});
it("reconciles exact reviewed editions once, aggregates a payout and suspends delivery on refund",async()=>{
  const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
  const agentFile=join(dir,"agent.json");
  writeFileSync(agentFile,JSON.stringify({...JSON.parse(readFileSync(agentFile,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
  privateWrite("etsy-session.json",JSON.stringify(session));
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  selectServices([serviceId],0,catalogueRevision,true);
  decideOperation(true,0,true);
  const business=saveBusinessCopy({template:serviceId,brand:"North Star"});
  withSales(db=>{demandStore(db);
    db.prepare("INSERT INTO demand_experiments(id,hypothesis,market,channel,startedAt,timeLimitMinutes) VALUES(1,'fixture','AU','Etsy',?,60)").run(Date.now());
    db.prepare("UPDATE business_copies SET experimentId=1 WHERE id=?").run(business.id);
  });
  const source=sha(fulfilService(serviceId,sellerInput).content);
  const folder=join(home,"etsy-prints",serviceId+"-0",source);
  mkdirSync(folder,{recursive:true});
  const pdf=Buffer.from("%PDF-fixture"),image=Buffer.from([255,216,255,1]);
  writeFileSync(join(folder,"etsy.pdf"),pdf);
  writeFileSync(join(folder,"preview.jpg"),image);
  writeFileSync(join(folder,"manifest.json"),JSON.stringify({source,pdf:sha(pdf),image:sha(image)}));
  privateWrite("etsy-"+serviceId+"-0.json",JSON.stringify({sellerInput}));
  const review={serviceId,edition:0,shopId:2,userId:1,title:"North Star printable portrait",
    description:"North Star provides one static printable portrait of a dog in a PDF file.",
    taxonomyId:12,creativeContribution:"Owner created the original composition and reviewed it.",
    feeReserveCents:100,expectedRevenueCents:price,adultOwner:true,rightsChecked:true,
    approvedEtsyApp:true,reviewedFiles:true,noPersonalCard:true};
  const {fingerprint,listing}=reviewEtsy(review);
  await requestEtsy(review,fingerprint);
  for(const p of readFinanceOverview("chief-of-staff").purchases)withFinance(f=>f.decide(p.id,"approved"));
  let active=false,refund=false,writes=0;
  const item=()=>({user_id:1,shop_id:2,listing_id:4,listing_type:"download",state:active?"active":"draft",
    quantity:1,should_auto_renew:false,title:listing.title,description:listing.description,
    taxonomy_id:12,who_made:"i_did",when_made:"2020_2026",is_supply:false,price:money(price)});
  const fake:typeof fetch=async(url,init)=>{
    const path=new URL(String(url)).pathname;
    if(init?.method==="POST" || init?.method==="PATCH"){
      writes++;
      if(path.endsWith("/images"))return Response.json({listing_id:4,listing_image_id:5});
      if(path.endsWith("/files"))return Response.json({listing_id:4,listing_file_id:6});
      if(init.method==="PATCH")active=true;
      return Response.json(item());
    }
    if(path.endsWith("/users/me"))return Response.json({user_id:1,shop_id:2});
    if(path.endsWith("/shops/2"))return Response.json({user_id:1,shop_id:2,shop_name:"Fixture",
      currency_code:"AUD",shop_location_country_iso:"AU",is_vacation:false,is_etsy_payments_onboarded:true});
    if(path.endsWith("/images"))return Response.json({count:1,results:[{listing_id:4,listing_image_id:5}]});
    if(path.endsWith("/files"))return Response.json({count:1,results:[{listing_id:4,listing_file_id:6}]});
    if(path.endsWith("/transactions"))return Response.json({count:0,results:[]});
    const m=path.match(/\/receipts\/(\d+)(\/payments)?$/);
    if(m){const id=Number(m[1]);return Response.json(m[2]?{count:1,results:[payment(id,false,refund && id===101)]}:receipt(id,refund && id===101));}
    return Response.json(item());
  };
  setEtsyLive(fingerprint);
  await etsyTick(fake);
  expect(writes).toBe(4);
  setEtsyLive(null);
  const readonly:typeof fetch=async(url,init)=>{
    expect(init?.method??"GET").toBe("GET");
    return fake(url,init);
  };
  const purchase="etsy-"+fingerprint;
  expect(()=>marketplaceBindingPreview(purchase,"wrong-business")).toThrow();
  const p=marketplaceBindingPreview(purchase,business.id);
  bindMarketplace(purchase,business.id,p.fingerprint,true);
  const approve=(id:number)=>approveMarketplacePurchase({purchase,receiptId:id,buyerId:id+100,
    evidence:"Owner verified independent fixture buyer "+id,approved:true},readonly);
  const first=await approve(101),second=await approve(102);
  expect(first?.state).toBe("settled");
  expect(second?.state).toBe("settled");
  await approve(101);
  await expect(approve(103)).rejects.toThrow();
  const ledger=readCustomerPaymentLedger().payments.filter(p=>p.provider==="etsy");
  expect(ledger).toHaveLength(2);
  expect(ledger.map(p=>p.feeCents)).toEqual([100,100]);
  const references=ledger.map(p=>p.reference);
  expect(marketplaceDeliveryAllowed(references[0],{business:business.id,edition:0})).toBe(true);
  expect(marketplaceDeliveryAllowed(references[0],{business:business.id,edition:1})).toBe(false);
  const payout={payout:"PAYOUT-1",statement:"BANK-1",bankAt:Date.now(),bankCents:2*(price-100)-50,
    otherFeesCents:50,references,providerDocumentSha256:sha("Etsy statement"),bankDocumentSha256:sha("Bank statement"),approved:true};
  expect(recordMarketplacePayoutHold({payout:payout.payout,references,
    providerDocumentSha256:payout.providerDocumentSha256,approved:true}).state).toBe("held");
  expect(marketplaceStatus().payouts[0].state).toBe("held");
  expect(()=>recordMarketplacePayout({...payout,bankCents:payout.bankCents+1})).toThrow();
  expect(recordMarketplacePayout(payout).state).toBe("matched");
  expect(recordMarketplacePayout(payout).state).toBe("matched");
  expect(()=>recordMarketplacePayout({...payout,payout:"PAYOUT-2",statement:"BANK-2"})).toThrow();
  refund=true;
  await syncMarketplace(readonly,true,()=>true,first!.reference);
  expect(readCustomerPaymentLedger().payments.find(p=>p.reference===first!.reference))
    .toMatchObject({business:business.id,state:"refunded",refundedCents:200});
  expect(marketplaceDeliveryAllowed(first!.reference,{business:business.id,edition:0})).toBe(false);
  expect(marketplaceStatus().payouts[0].state).toBe("review required");
  const unavailable:typeof fetch=async()=>{throw Error("Provider unavailable");};
  await syncMarketplace(unavailable,true,()=>true,first!.reference);
  expect(readCustomerPaymentLedger().payments.find(p=>p.reference===first!.reference))
    .toMatchObject({business:business.id,state:"unverified",refundedCents:200});
  expect(marketplaceDeliveryAllowed(first!.reference,{business:business.id,edition:0})).toBe(false);
  await syncMarketplace(readonly,true,()=>true,first!.reference);
  expect(readCustomerPaymentLedger().payments.find(p=>p.reference===first!.reference))
    .toMatchObject({business:business.id,state:"refunded",refundedCents:200});
  expect(writes).toBe(4);
},30000);
