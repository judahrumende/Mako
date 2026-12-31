import {mkdtempSync,rmSync,readFileSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi,beforeEach,afterEach} from "vitest";
import {createConfiguredAgent,setUnattended} from "../local-config.js";
import {privateWrite} from "../inference/chatgpt-session.js";
import {withFinance,readFinanceOverview} from "../manual-finance.js";
import {decideOperation,operationStore} from "../commerce/commercial-mandate.js";
import {selectServices,catalogueRevision} from "../commerce/service-mandate.js";
import {beginEtsy,currentEtsy,etsySession} from "../commerce/etsy-session.js";
import {setEtsyLive,etsyStatus,etsyTick,requestEtsy,reviewEtsy} from "../commerce/etsy-publisher.js";
import {planCommand} from "../commerce/business-copies.js";
import {etsyReceipt} from "../commerce/etsy-receipts.js";

// Legacy wildlife campaigns reference a private book package. Keep the
// compatibility tests independent of a developer's local seller files.
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const {createHash} = await import("node:crypto");
  const pdf = Buffer.from("%PDF-legacy-fixture");
  const image = Buffer.from([0xff, 0xd8, 0xff, ...Buffer.from("legacy-image-fixture")]);
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const manifest = JSON.stringify({sha256:{"etsy.pdf":hash(pdf),"preview.jpg":hash(image)},
    etsy:{title:"Example wildlife book",description:"Example wildlife book description"}});
  return {...fs, readFileSync: ((path: Parameters<typeof fs.readFileSync>[0], ...options: unknown[]) => {
    const name = String(path);
    if (name.includes("/artifacts/marketplace-book/")) {
      if (name.endsWith("/etsy.pdf")) return pdf;
      if (name.endsWith("/preview.jpg")) return image;
      if (name.endsWith("/listing.json")) return manifest;
    }
    return Reflect.apply(fs.readFileSync, fs, [path, ...options]);
  }) as typeof fs.readFileSync};
});

let home:string;
const client={userId:1,shopId:2,keystring:"key",sharedSecret:"secret",redirectUri:"https://example.invalid/auth"};
const session={...client,accessToken:"1.fixture",refreshToken:"1.offline",expiresAt:Date.now()+3600000};
const review={userId:1,shopId:2,title:"Fixture wildlife prints",description:"This is a test listing for a wildlife book, used for offline verification only.",
  taxonomyId:12,creativeContribution:"Fixture owner direction and composition",feeReserveCents:100,expectedRevenueCents:500,
  adultOwner:true,rightsChecked:true,approvedEtsyApp:true,reviewedFiles:true,noPersonalCard:true};
const account={user_id:1,shop_id:2};
const shop={...account,shop_name:"Fixture",currency_code:"AUD",is_vacation:false,shop_location_country_iso:"AU",is_etsy_payments_onboarded:true};
const price={currency_code:"AUD",amount:1600,divisor:100};
const tx={listing_id:4,transaction_id:8,receipt_id:7,seller_user_id:1,quantity:1,is_digital:true,price};
const paid={receipt_id:7,seller_user_id:1,is_paid:true,status:"paid",discount_amt:{...price,amount:0},transactions:[tx],refunds:[],total_price:price};
function mock(fail=false,quantity=1){
  const snapshot=reviewEtsy(review);
  const draft={...account,listing_id:4,state:"draft",quantity,should_auto_renew:false,listing_type:"download",
    title:review.title,description:snapshot.listing.description,taxonomy_id:12,who_made:"i_did",when_made:"2020_2026",is_supply:false,price};
  const image={listing_id:4,listing_image_id:5},file={listing_id:4,listing_file_id:6};
  const writes:string[]=[];
  let active=false;
  const fetcher:typeof fetch=async(url,init)=>{
    const path=new URL(String(url)).pathname;
    if(init?.method==="POST"||init?.method==="PATCH"){
      writes.push(path);
      if(fail)throw Error("Ambiguous write");
      if(path.endsWith("/images"))return Response.json(image);
      if(path.endsWith("/files"))return Response.json(file);
      if(init.method==="PATCH")active=true;
    }
    if(path.endsWith("/me"))return Response.json(account);
    if(path.endsWith("/shops/2"))return Response.json(shop);
    if(path.endsWith("/images"))return Response.json({count:1,results:[image]});
    if(path.endsWith("/files"))return Response.json({count:1,results:[file]});
    if(path.endsWith("/transactions"))return Response.json({count:1,results:[tx]});
    if(path.endsWith("/receipts/7"))return Response.json({...paid,buyer_email:"private@example.invalid"});
    return Response.json(active?{...draft,state:"active"}:draft);
  };
  return {fetcher,writes};
}
beforeEach(async()=>{
  home=mkdtempSync(join(tmpdir(),"marketplace-"));
  vi.stubEnv("ARCHIPELAGO_HOME",home);
  vi.stubEnv("ARCHIPELAGO_FIXTURE_URL",undefined);
  vi.stubEnv("ARCHIPELAGO_PORTFOLIO_ORIGIN",undefined);
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE",undefined);
  const dir=await createConfiguredAgent({id:"chief-of-staff",name:"Chief",instructions:"Draft",openRouterKey:"fixture"});
  const file=join(dir,"agent.json");
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,"utf8")),providerChain:["chatgpt","openai"],unattended:false}));
  setUnattended(dir,{monthlyLimitNanos:100000000,maxRequestNanos:2000000});
  privateWrite("openai-connection.json",JSON.stringify({key:"fixture",checkedAt:Date.now()}));
  privateWrite("etsy-session.json",JSON.stringify(session));
  withFinance(f=>{
    f.saveBank({name:"Fixture",bsb:"123456",accountNumber:"123456789"});
    f.saveBudget({seedCents:2000,reserveCents:1000,reinvestPercent:50,minimumReturnPercent:200});
    f.saveBusinessIdentity({name:"Fixture",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true});
  });
  selectServices(["colouring"],0,catalogueRevision,true);
  decideOperation(true,0,true);
});
afterEach(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});});
const request=()=>requestEtsy(review,reviewEtsy(review).fingerprint);
function approve(){
  const purchases=readFinanceOverview("chief-of-staff").purchases;
  expect(purchases).toHaveLength(1);
  withFinance(f=>f.decide(purchases[0].id,"approved"));
}
it("requires exact seller review, fee approval and opt-in and runs once across concurrent ticks",async()=>{
  expect(()=>reviewEtsy({...review,adultOwner:false})).toThrow();
  expect(()=>reviewEtsy({...review,reviewedFiles:false})).toThrow();
  await expect(requestEtsy({...review,title:"Changed"},reviewEtsy(review).fingerprint)).rejects.toThrow();
  await request();await request();
  const {fetcher,writes}=mock();
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  await etsyTick(fetcher);
  expect(writes).toEqual([]);
  approve();
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE",undefined);
  await etsyTick(fetcher);
  expect(writes).toEqual([]);
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  await Promise.all([etsyTick(fetcher),etsyTick(fetcher)]);
  await etsyTick(fetcher);
  expect(writes).toHaveLength(4);
  expect(etsyStatus()).toMatchObject({phase:"monitor",state:"active",lastReceipt:{state:"paid-on-etsy",grossAudCents:1600}});
  const result=planCommand({action:"etsy"},()=>{throw Error()});
  expect(result).not.toContain("private@example");
  expect(readFinanceOverview("chief-of-staff").budget.revenueCents).toBe(0);
});
it("never repeats an uncertain write even after reopening records",async()=>{
  await request();approve();vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  const {fetcher,writes}=mock(true);
  await etsyTick(fetcher);
  expect(etsyStatus()).toMatchObject({phase:"review-required",attempt:"draft"});
  await etsyTick(fetcher);
  expect(writes).toHaveLength(1);
});
it.each(["draft","image","file","publish"] as const)("holds the %s phase after the fixture records a write and loses its acknowledgement",async(phase)=>{
  await request();approve();vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  const {fetcher,writes}=mock();
  let lost=false;
  const providerEffects:Array<{phase:typeof phase,path:string,method:string|undefined,body:string|undefined}>=[];
  const isTarget=(url:string,method:string|undefined)=>{
    const path=new URL(url).pathname;
    if(phase==="draft")return method==="POST"&&path.endsWith("/listings");
    if(phase==="image")return method==="POST"&&path.endsWith("/images");
    if(phase==="file")return method==="POST"&&path.endsWith("/files");
    return method==="PATCH"&&path.endsWith("/listings/4");
  };
  const transport:typeof fetch=async(url,init)=>{
    const response=await fetcher(url,init);
    if(!lost&&isTarget(String(url),init?.method)){
      lost=true;
      // The fixture records the effect as committed before dropping the ack.
      const body=init?.body instanceof URLSearchParams?init.body.toString():typeof init?.body==="string"?init.body:undefined;
      providerEffects.push({phase,path:new URL(String(url)).pathname,method:init?.method,body});
      throw Error("fixture: recorded the write, then lost the acknowledgement");
    }
    return response;
  };
  const fingerprint=reviewEtsy(review).fingerprint,purchase="etsy-"+fingerprint;
  await etsyTick(transport);
  expect(providerEffects).toHaveLength(1);
  expect(providerEffects[0]).toMatchObject({phase,method:phase==="publish"?"PATCH":"POST"});
  expect(providerEffects[0].path).toMatch(phase==="draft"?/\/shops\/2\/listings$/:phase==="image"?/\/shops\/2\/listings\/4\/images$/:phase==="file"?/\/shops\/2\/listings\/4\/files$/:/\/shops\/2\/listings\/4$/);
  if(phase==="draft")expect(new URLSearchParams(providerEffects[0].body).get("title")).toBe(review.title);
  const firstWrites=[...writes];
  expect(etsyStatus()).toMatchObject({phase:"review-required",attempt:phase});
  const before=operationStore(false,db=>{
    const row=db.prepare<[string],{record:string}>("SELECT record FROM etsy_campaigns WHERE purchase=?").get(purchase);
    return row?JSON.parse(row.record):null;
  });
  expect(before).toMatchObject({purchase,phase,uncertain:phase,shopId:2,userId:1,listing:{title:review.title}});
  await etsyTick(transport);
  expect(writes).toEqual(firstWrites);
  expect(providerEffects).toHaveLength(1);
  expect(etsyStatus()).toMatchObject({phase:"review-required",attempt:phase});
  const after=operationStore(false,db=>{
    const row=db.prepare<[string],{record:string}>("SELECT record FROM etsy_campaigns WHERE purchase=?").get(purchase);
    return row?JSON.parse(row.record):null;
  });
  expect(after).toEqual(before);
});
it("rechecks revocation between remote calls",async()=>{
  await request();approve();vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  const {fetcher,writes}=mock();
  await etsyTick(async(u,o)=>{
    const r=await fetcher(u,o);
    if(writes.length===1)selectServices([],1,catalogueRevision,true);
    return r;
  });
  expect(writes).toHaveLength(1);
});
it("checks PKCE state, callback, owner and refresh without exposing tokens",async()=>{
  const auth=beginEtsy(client),url=new URL(auth.url);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const callback=client.redirectUri+"?code=test&state="+url.searchParams.get("state");
  const responses=[{token_type:"Bearer",access_token:"1.new",refresh_token:"1.fresh",expires_in:3600},account,shop];
  const fetcher=vi.fn(async()=>Response.json(responses.shift()));
  await expect(auth.finish(callback+"x",fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  expect(await auth.finish(callback,fetcher)).toEqual({shopName:"Fixture"});
  await expect(auth.finish(callback,fetcher)).rejects.toThrow();
  expect(etsySession()?.accessToken).toBe("1.new");
  privateWrite("etsy-session.json",JSON.stringify({...session,expiresAt:0}));
  await expect(currentEtsy(fetcher)).rejects.toThrow();
  await expect(currentEtsy(fetcher)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each([
  [{status:"partially refunded"},"reversed-or-adjusted"],
  [{refunds:[{}]},"reversed-or-adjusted"],
  [{transactions:[tx,tx]},"review"],
  [{total_price:{...price,amount:1599}},"review"],
  [{is_paid:false},"pending"]
])("withholds unconfirmed or adjusted receipts %j",async(change,state)=>{
  const responses=[{count:1,results:[tx]},{...paid,...change}];
  expect(await etsyReceipt(session,4,1600,async()=>Response.json(responses.shift()))).toEqual({state});
});
it("binds persistent enablement to the approved batch and respects pauses",async()=>{
  const batch={...review,quantity:2};
  expect(()=>reviewEtsy({...batch,feeReserveCents:99})).toThrow();
  expect(()=>reviewEtsy({...batch,quantity:11})).toThrow();
  const {fingerprint}=reviewEtsy(batch);
  await requestEtsy(batch,fingerprint);
  expect(()=>setEtsyLive(fingerprint)).toThrow();
  approve();
  expect(()=>setEtsyLive("wrong")).toThrow();
  setEtsyLive(fingerprint);
  expect(etsyStatus()).toMatchObject({enabled:true,quantity:2});
  setEtsyLive(null);
  const {fetcher,writes}=mock(false,2);
  await etsyTick(fetcher);
  expect(writes).toHaveLength(0);
  setEtsyLive(fingerprint);
  await etsyTick(fetcher);
  expect(writes).toHaveLength(4);
  expect(etsyStatus()).toMatchObject({phase:"monitor",lastReceipt:{paid:1}});
});
it("holds publication if the seller changed",async()=>{
  await request();approve();
  vi.stubEnv("ARCHIPELAGO_ETSY_LIVE","1");
  withFinance(f=>f.saveBusinessIdentity({name:"Other",abn:"51824753556",contact:"seller@example.invalid",gst:"not-registered",approved:true}));
  const {fetcher,writes}=mock();
  await etsyTick(fetcher);
  expect(writes).toHaveLength(0);
});
it("reconciles a batch without counting refunds, duplicates or excess sales",async()=>{
  const second={...tx,receipt_id:12,transaction_id:14};
  const responses=[{count:2,results:[tx,second]},paid,{...paid,transactions:[second],receipt_id:12,refunds:[{}]}];
  expect(await etsyReceipt(session,4,1600,async()=>Response.json(responses.shift()),2))
    .toMatchObject({paid:1,adjusted:1,grossAudCents:1600});
  for(const quantity of [1,2]){
    const duplicate=[{count:2,results:[tx,tx]},paid];
    expect(await etsyReceipt(session,4,1600,async()=>Response.json(duplicate.shift()),quantity)).toEqual({state:"review"});
  }
});

it("keeps independently authorised editions running when one write is uncertain",async()=>{
  const {preparePrint,printFiles}=await import("../commerce/etsy-editions.js");
  const serviceId="pet-portraits";
  selectServices(["colouring",serviceId],1,catalogueRevision,true);
  await expect(preparePrint("hobby-guide",0)).rejects.toThrow();
  await expect(preparePrint(serviceId,-1)).rejects.toThrow();
  const setup=await preparePrint(serviceId,0);
  expect(setup).toHaveProperty("edit");
  await expect(preparePrint(serviceId,0)).rejects.toThrow();
  const custom=JSON.stringify({sellerInput:"Floppy|dog|#997529"});
  privateWrite("etsy-pet-portraits-0.json",custom);
  await preparePrint(serviceId,0);
  expect(printFiles(serviceId,0).pdf.subarray(0,5).toString()).toBe("%PDF-");
  const second={...review,serviceId,edition:0,title:"Floppy the dog printable portrait",
    description:"A single static A4 portrait of Floppy the dog. Download the printable file and print at home."};
  const {fingerprint,listing}=reviewEtsy(second);
  await preparePrint(serviceId,0);
  expect(reviewEtsy(second).fingerprint).toBe(fingerprint);
  await request();
  await requestEtsy(second,fingerprint);
  const changed={...second,title:"Another listing for the same artwork"};
  await expect(requestEtsy(changed,reviewEtsy(changed).fingerprint)).rejects.toThrow();
  const purchases=readFinanceOverview("chief-of-staff").purchases;
  expect(purchases).toHaveLength(2);
  for(const purchase of purchases)withFinance(f=>f.decide(purchase.id,"approved"));
  setEtsyLive(reviewEtsy(review).fingerprint);
  await etsyTick(mock(true).fetcher);
  const {writes,fetcher}=mock();
  await etsyTick(fetcher);
  expect(writes).toHaveLength(0);
  setEtsyLive(fingerprint);
  await etsyTick(async(url,init)=>{
    const r=await fetcher(url,init);
    const row=await r.json();
    if(String(url).endsWith("/transactions?limit=11"))return Response.json({count:0,results:[]});
    if(row.listing_type)return Response.json({...row,title:listing.title,description:listing.description,
      price:{...price,amount:listing.priceCents}});
    return Response.json(row);
  });
  expect(writes).toHaveLength(4);
  expect(etsyStatus()).toMatchObject({phase:"portfolio",campaigns:[
    {phase:"review-required",serviceId:"colouring"},
    {phase:"monitor",serviceId,edition:0,lastReceipt:{state:"no-sale"}}
  ]});
  setEtsyLive(null);
  expect(etsyStatus()).toMatchObject({campaigns:[{enabled:false},{enabled:false}]});
},20000);
