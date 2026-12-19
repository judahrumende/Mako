// Local Owner control. This command never publishes, charges or moves funds.
import {createHash} from "node:crypto";
import {readFileSync,statSync} from "node:fs";
import {createInterface} from "node:readline/promises";
import {privateRead,privateWrite} from "../src/inference/chatgpt-session.ts";
import {marketplaceStatus,marketplaceBindingPreview,bindMarketplace,marketplacePurchasePreview,
  approveMarketplacePurchase,recordMarketplacePayout,recordMarketplacePayoutHold,syncMarketplace} from "../src/commerce/marketplace-store.ts";

const hash=v=>createHash("sha256").update(v).digest("hex");
const read=()=>{
  const raw=privateRead("marketplace-review.json");
  if(!raw)throw Error("Initialize the private review file.");
  return JSON.parse(raw);
};
async function confirm(fingerprint,message){
  if(!process.stdin.isTTY)throw Error("Interactive Owner review required.");
  const rl=createInterface({input:process.stdin,output:process.stdout});
  try{
    if((await rl.question(message+" Enter "+fingerprint+" to confirm. ")).trim()!==fingerprint)
      throw Error("Review not confirmed.");
  }finally{rl.close();}
}
function documentHash(path){
  if(typeof path!=="string" || !statSync(path).isFile() || statSync(path).size>20_000_000)
    throw Error("Select the original statement file.");
  return hash(readFileSync(path));
}
try{
  const [action="status",purchase,business]=process.argv.slice(2);
  if(action==="status")console.log(JSON.stringify(marketplaceStatus(),null,2));
  else if(action==="init"){
    if(privateRead("marketplace-review.json")!==undefined)throw Error("Review file already exists.");
    privateWrite("marketplace-review.json",JSON.stringify({purchase:"",receiptId:0,buyerId:0,buyerEvidence:"",
      payout:"",statement:"",bankAt:0,bankCents:0,otherFeesCents:0,references:[],
      providerDocumentPath:"",bankDocumentPath:""},null,2));
    console.log("Created private marketplace-review.json in the fleet directory.");
  }else if(action==="binding"){
    const p=marketplaceBindingPreview(purchase,business);
    console.log(JSON.stringify(p,null,2));
  }else if(action==="bind"){
    const p=marketplaceBindingPreview(purchase,business);
    console.log(JSON.stringify(p,null,2));
    await confirm(p.fingerprint,"Confirm this seller, Business and exact edition.");
    console.log(bindMarketplace(purchase,business,p.fingerprint,true));
  }else if(action==="purchase"){
    const p=await marketplacePurchasePreview(purchase,Number(business));
    console.log(JSON.stringify(p,null,2));
  }else if(action==="approve"){
    const input=read(),p=await marketplacePurchasePreview(input.purchase,input.receiptId);
    console.log(JSON.stringify(p,null,2));
    const fingerprint=hash(JSON.stringify([p,input.buyerId,input.buyerEvidence]));
    await confirm(fingerprint,"Confirm the buyer is independent and the evidence identifies this purchase.");
    console.log(await approveMarketplacePurchase({purchase:input.purchase,receiptId:input.receiptId,
      buyerId:input.buyerId,evidence:input.buyerEvidence,approved:true}));
  }else if(action==="sync")console.log(await syncMarketplace(fetch,true));
  else if(action==="hold"){
    const input=read();
    const p={payout:input.payout,references:input.references,providerDocumentSha256:documentHash(input.providerDocumentPath)};
    console.log(JSON.stringify(p,null,2));
    await confirm(hash(JSON.stringify(p)),"Confirm the original Etsy statement shows this payout is held.");
    console.log(recordMarketplacePayoutHold({...p,approved:true}));
  }else if(action==="payout"){
    const input=read();
    const p={payout:input.payout,statement:input.statement,bankAt:input.bankAt,bankCents:input.bankCents,
      otherFeesCents:input.otherFeesCents,references:input.references,
      providerDocumentSha256:documentHash(input.providerDocumentPath),bankDocumentSha256:documentHash(input.bankDocumentPath)};
    console.log(JSON.stringify(p,null,2));
    await confirm(hash(JSON.stringify(p)),"Confirm the original Etsy payout and bank statement match these exact members.");
    console.log(recordMarketplacePayout({...p,approved:true}));
  }else throw Error("Unknown action.");
}catch{
  console.error("Marketplace reconciliation unavailable. Check the original seller, reviewed edition, evidence and local configuration.");
  process.exitCode=1;
}
