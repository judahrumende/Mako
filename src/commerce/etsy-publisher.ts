import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {withFleetLock} from "../dispatch-lock.js";
import {fleetDirectory} from "../fleet-paths.js";
import {cents,readFinanceOverview,withFinance} from "../manual-finance.js";
import {commercialEnabled,commercialMandate,operationStore} from "./commercial-mandate.js";
import {approvedServiceIds} from "./service-mandate.js";
import {allServices} from "./service-catalog.js";
import {privateRead,privateWrite} from "../inference/chatgpt-session.js";
import {etsyApi,validEtsyTitle,type EtsyListing} from "./etsy-api.js";
import {etsyReceipt} from "./etsy-receipts.js";
import {currentEtsy,etsySession} from "./etsy-session.js";

const digest=(data:string|Buffer)=>createHash("sha256").update(data).digest("hex");
const agent="chief-of-staff";
import {printFiles} from "./etsy-editions.js";
const folder=fileURLToPath(new URL("../../artifacts/marketplace-book/",import.meta.url));
const disclosure="The text and illustrations were generated using AI and vector drawing code.";
type ProductKey={serviceId?:string;edition?:number};
export type SellerReview=ProductKey & {
  quantity?:number; title:string; description:string; taxonomyId:number; feeReserveCents:number; expectedRevenueCents:number;
  creativeContribution:string; adultOwner:boolean; rightsChecked:boolean; approvedEtsyApp:boolean;
  reviewedFiles:boolean; noPersonalCard:boolean; shopId:number; userId:number;
};
type Phase="fee-approval"|"draft"|"image"|"file"|"publish"|"monitor";
type Job=ProductKey & {
  source?:string;
  identity:string; phase:Phase; shopId:number; userId:number; revision:number; purchase:string; listing:EtsyListing;
  pdf:string; image:string; reserve:number; approvedAt:number;
  listingId?:number; imageId?:number; fileId?:number; remote?:string;
  uncertain?:Phase; next?:number; checked?:number; receipt?:Awaited<ReturnType<typeof etsyReceipt>>;
  problem?:string;
};
function files({serviceId,edition}:ProductKey){
  if(serviceId!==undefined || edition!==undefined){
    if(typeof serviceId!=="string"||typeof edition!=="number")throw Error("Check both service and edition.");
    return printFiles(serviceId,edition);
  }
  const pdf=readFileSync(join(folder,"etsy.pdf"));
  const image=readFileSync(join(folder,"preview.jpg"));
  const manifest=JSON.parse(readFileSync(join(folder,"listing.json"),"utf8"));
  if(digest(pdf)!==manifest.sha256["etsy.pdf"]||digest(image)!==manifest.sha256["preview.jpg"]||
     pdf.length>20000000 || image.length>20000000)throw Error("Recheck the book package.");
  return {pdf,image,example:manifest.etsy,source:undefined};
}
// Earlier workspaces may have an in-flight wildlife publication. Preserve
// its exact state until the first keyed update supersedes it.
function campaigns():Job[]{
  if(!commercialMandate())return [];
  return operationStore(false,db=>{
    const records=new Map<string,Job>();
    for(const table of ["etsy_publication","etsy_campaigns"]){
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(table))continue;
      for(const row of db.prepare<[],{record:string}>("SELECT record FROM "+table+" ORDER BY rowid").iterate()){
        const job:Job=JSON.parse(row.record);
        records.set(job.purchase,job);
      }
    }
    return [...records.values()];
  });
}
// Read-only evidence for reconciliation. The approved package and seller are
// pinned by the publication record; unconfirmed writes cannot be imported.
export function marketplaceCampaigns(){
  return campaigns().filter(j=>j.phase==="monitor" && !j.uncertain && !!j.serviceId &&
    Number.isSafeInteger(j.edition) && !!j.source && !!j.listingId).map(j=>({
      purchase:j.purchase,serviceId:j.serviceId!,edition:j.edition!,source:j.source!,
      shopId:j.shopId,userId:j.userId,identity:j.identity,listingId:j.listingId!,
      listing:j.listing,pdf:j.pdf,revision:j.revision
    }));
}
function store(j:Job){
  operationStore(true,db=>{
    db.exec("CREATE TABLE IF NOT EXISTS etsy_campaigns(purchase TEXT PRIMARY KEY,record TEXT NOT NULL)");
    db.prepare("INSERT INTO etsy_campaigns VALUES(?,?) ON CONFLICT(purchase) DO UPDATE SET record=excluded.record")
      .run(j.purchase,JSON.stringify(j));
  });
}
function sellerIdentity(){
  const seller=withFinance(f=>f.businessIdentity());
  if(!seller)throw Error("Confirm the seller identity.");
  return digest(JSON.stringify(seller));
}
function optedIn(j:Job){
  const enabled=privateRead("etsy-live.json");
  return process.env.ARCHIPELAGO_ETSY_LIVE!=="0" &&
    (enabled===undefined ? !j.serviceId && process.env.ARCHIPELAGO_ETSY_LIVE==="1" : enabled.split("\n").includes(j.purchase));
}
export function setEtsyLive(fingerprint:string|null){
  if(fingerprint===null){privateWrite("etsy-live.json","paused");return;}
  const j=campaigns().find(x=>x.purchase==="etsy-"+fingerprint);
  if(!j || j.uncertain || j.purchase!=="etsy-"+fingerprint || !authorized(j))
    throw Error("Review approvals before enabling.");
  const active=(privateRead("etsy-live.json")??"").split("\n").filter(id=>/^etsy-[a-f0-9]{64}$/.test(id));
  privateWrite("etsy-live.json",[...new Set([...active,j.purchase])].join("\n"));
}
export function etsyStatus(){
  const jobs=campaigns();
  if(!jobs.length)return {phase:"not-configured"};
  if(jobs.length===1)return describe(jobs[0]);
  return {phase:"portfolio",campaigns:jobs.map(describe)};
}
function describe(j:Job){
  return {serviceId:j.serviceId??"colouring",edition:j.edition,phase:j.uncertain?"review-required":j.phase,attempt:j.uncertain,problem:j.problem,
    enabled:optedIn(j),quantity:j.listing.quantity??1,listingId:j.listingId,state:j.remote,observedAt:j.checked,lastReceipt:j.receipt,
    payout:"Not verified. Etsy Payments handles checkout and deposits."};
}
function eligible(j:Job){
  return commercialEnabled() && commercialMandate()?.revision===j.revision &&
    approvedServiceIds().includes(j.serviceId??"colouring") &&
    allServices.find(s=>s.id===(j.serviceId??"colouring"))?.priceCents===j.listing.priceCents;
}
export function reviewEtsy(input:SellerReview){
  const {pdf,image,example,source}=files(input);
  const price=allServices.find(s=>s.id===(input.serviceId??"colouring"))!.priceCents;
  const session=etsySession();
  if(!session || input.shopId!==session.shopId || input.userId!==session.userId ||
    ![input.adultOwner,input.rightsChecked,input.approvedEtsyApp,input.reviewedFiles,input.noPersonalCard].every(v=>v===true) ||
    typeof input.creativeContribution!=="string" || input.creativeContribution.trim().length<20 ||
    typeof input.title!=="string" || !validEtsyTitle(input.title.trim()) ||
    typeof input.description!=="string" || input.description.trim().length<50 || input.description.length>5000 ||
    input.description.trim()===example.description.trim() || input.title.trim()===example.title.trim() ||
    !Number.isSafeInteger(input.taxonomyId)||input.taxonomyId<=0)throw Error("Check seller eligibility, original listing copy, design contribution and assets.");
  const quantity=input.quantity??1;
  if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10)throw Error("Approve 1 to 10 copies.");
  // Conservative minimum allowance per unit. Seller still checks actual FX and taxes.
  const reserve=cents(input.feeReserveCents,quantity*50);
  const expected=cents(input.expectedRevenueCents,0);
  if(expected>price*quantity)throw Error("Expected proceeds cannot exceed the listing price.");
  const listing={quantity,title:input.title.trim(),description:input.description.trim()+"\n\n"+(source?"One static A4 printable PDF. AI and drawing or typesetting code were used to create this design.":disclosure),
    taxonomyId:input.taxonomyId,priceCents:price};
  const snapshot={...(source?{source,serviceId:input.serviceId,edition:input.edition}:{}),listing,identity:sellerIdentity(),shopId:input.shopId,userId:input.userId,revision:commercialMandate()?.revision??0,
    reserve,expected,pdf:digest(pdf),image:digest(image),contribution:digest(input.creativeContribution)};
  return {...snapshot,fingerprint:digest(JSON.stringify(snapshot))};
}

// Only the local seller command can create a request. The Chief cannot
// approve it. The Finance decision reserves capital under the existing cap.
export async function requestEtsy(input:SellerReview,confirmation:string){
  return withFleetLock(fleetDirectory(),"etsy",async()=>{
    const {fingerprint,expected,...snapshot}=reviewEtsy(input);
    if(confirmation!==fingerprint)throw Error("The seller review changed.");
    const purchase="etsy-"+fingerprint;
    const jobs=campaigns();
    const previous=jobs.find(j=>j.purchase===purchase);
    if(previous)return describe(previous);
    if(jobs.some(j=>j.pdf===snapshot.pdf || j.image===snapshot.image ||
        (snapshot.source && j.source===snapshot.source) ||
        (j.serviceId===snapshot.serviceId && j.edition===snapshot.edition)))
      throw Error("This edition is already in the publication queue.");
    const j:Job={...snapshot,purchase,phase:"fee-approval",approvedAt:Date.now()};
    if(!eligible(j))throw Error("Commercial authority and this offer must be active.");
    withFinance(f=>{
      if(!f.businessIdentity())throw Error("Confirm the seller identity.");
      f.propose({id:purchase,agent,merchant:"Etsy",checkout:"https://www.etsy.com/your/shops/me/finances/payment-account",
        amountCents:snapshot.reserve,expectedRevenueCents:expected,
        reason:"Publish "+j.listing.quantity+" digital "+(j.serviceId??"wildlife book")+" unit(s) in shop "+j.shopId+". USD 0.20 per listing or sold-unit renewal plus tax and FX. Expiry renewal off. Reconcile fees in Finance. Approval "+fingerprint});
    });
    store(j);
    return describe(j);
  });
}
function ready(j:Job){return optedIn(j)&&authorized(j);}
function authorized(j:Job){
  if(!eligible(j)||sellerIdentity()!==j.identity)return false;
  const session=etsySession();
  if(session?.userId!==j.userId||session.shopId!==j.shopId)return false;
  if(j.phase==="monitor")return true;
  const purchase=readFinanceOverview(agent).purchases.find(p=>p.id===j.purchase);
  return purchase?.status==="approved" && purchase.amountCents===j.reserve &&
    Date.now()-j.approvedAt<7*86400000;
}

// The lock prevents concurrent workers. Persist an uncertain effect just
// before each outbound write so a process crash cannot cause an auto-retry.
export async function etsyTick(transport=fetch,active=()=>true){
  if(!active() || !campaigns().length)return;
  return withFleetLock(fleetDirectory(),"etsy",async()=>{
    const j=campaigns().filter(x=>!x.uncertain&&(x.next??0)<=Date.now())
      .sort((a,b)=>(a.next??0)-(b.next??0)).find(ready);
    if(!j)return;
    try{
      const credentials=await currentEtsy(transport);
      if(!active()||!ready(j))return;
      const api=etsyApi(credentials,async(url,init)=>{
        if(!active()||!ready(j))throw Error("Publishing paused.");
        if(init?.method!=="GET"){
          j.uncertain=j.phase;
          store(j);
        }
        return transport(url,init);
      },`campaign:${j.purchase}:${j.pdf}:${j.image}:${digest(JSON.stringify(j.listing))}`);
      if(j.phase!=="monitor"){
        const {pdf,image,source}=files(j);
        if(source!==j.source || digest(pdf)!==j.pdf || digest(image)!==j.image)throw Error("Package changed.");
        if(j.phase==="fee-approval")j.phase="draft";
        while(j.phase!=="monitor"){
          switch(j.phase){
            case "draft":{
              const id=await api.createDraft(j.listing);
              if(campaigns().some(other=>other.listingId===id))throw Error("Reused listing ID.");
              j.listingId=id;j.phase="image";break;
            }
            case "image":j.imageId=await api.uploadImage(j.listingId!,image);j.phase="file";break;
            case "file":j.fileId=await api.uploadFile(j.listingId!,pdf);j.phase="publish";break;
            case "publish":{
              const result=await api.publish(j.listingId!,j.listing,j.imageId!,j.fileId!);
              j.remote=result.state;j.phase="monitor";break;
            }
          }
          delete j.uncertain;delete j.problem;
          store(j);
        }
      }
      await api.verify();
      const status=await api.status(j.listingId!);
      if(!active()||!ready(j))return;
      const receipt=await etsyReceipt(credentials,j.listingId!,j.listing.priceCents,async(url,init)=>{
        if(!active()||!ready(j))throw Error("Monitoring paused.");
        return transport(url,init);
      },j.listing.quantity);
      j.remote=status.state;
      j.receipt=receipt;j.checked=Date.now();j.next=j.checked+15*60000;
      delete j.problem;
    }catch{
      j.problem=j.uncertain?"Check the Etsy shop before any further action. No automatic retry.":"Check Etsy connection, account, permissions and product files.";
      j.next=Date.now()+30*60000;
    }
    store(j);
    return describe(j);
  });
}
