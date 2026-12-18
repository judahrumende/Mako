// Run locally as the adult shop owner. Never pass Etsy secrets in arguments.
import {createInterface} from "node:readline/promises";
import {Writable} from "node:stream";
import {mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {privateRead} from "../src/inference/chatgpt-session.ts";
import {withFleetLock} from "../src/dispatch-lock.ts";
import {fleetDirectory} from "../src/fleet-paths.ts";
import {preparePrint,printableIds} from "../src/commerce/etsy-editions.ts";
import {editionsFor} from "../src/commerce/product-editions.ts";
import {beginEtsy} from "../src/commerce/etsy-session.ts";
import {reviewEtsy,requestEtsy,etsyStatus,setEtsyLive} from "../src/commerce/etsy-publisher.ts";

function read(file){
  const raw=privateRead(file);
  if(!raw)throw Error("Missing "+file);
  return JSON.parse(raw);
}
const action=process.argv[2]??"status";
try{
  if(action==="status")console.log(JSON.stringify(etsyStatus(),null,2));
  else if(action==="editions"){
    for(const serviceId of printableIds)editionsFor(serviceId).forEach((e,i)=>console.log(serviceId,i,e.title));
  }else if(action==="prepare"){
    console.log(await preparePrint(process.argv[3],Number(process.argv[4])));
  }else if(action==="init"){
    const dir=fleetDirectory();
    mkdirSync(dir,{recursive:true,mode:0o700});
    for(const [file,fields] of Object.entries({
      "etsy-app.json":{keystring:"",sharedSecret:"",redirectUri:"",userId:0,shopId:0},
      "etsy-review.json":{userId:0,shopId:0,title:"",description:"",taxonomyId:0,quantity:1,
        creativeContribution:"",feeReserveCents:0,expectedRevenueCents:0,adultOwner:false,
        rightsChecked:false,reviewedFiles:false,approvedEtsyApp:false,noPersonalCard:false}
    })){
      if(privateRead(file)!==undefined)continue;
      writeFileSync(join(dir,file),JSON.stringify(fields,null,2)+"\n",{flag:"wx",mode:0o600});
    }
    console.log("Private templates ready in",dir);
  }else if(action==="pause"){
    setEtsyLive(null);
    console.log("Local Etsy automation paused. Check Etsy directly to stop an existing listing.");
  }else if(action==="connect"){
    if(!process.stdin.isTTY)throw Error();
    const auth=beginEtsy(read("etsy-app.json"));
    console.log("Open this Etsy consent link in your browser.\n"+auth.url);
    console.log("Paste the complete returned HTTPS address here. Input is hidden.");
    const rl=createInterface({input:process.stdin,terminal:true,output:new Writable({write(_chunk,_enc,cb){cb();}})});
    let result;
    try{
      const callback=await rl.question("");
      result=await withFleetLock(fleetDirectory(),"etsy",()=>auth.finish(callback));
    }finally{rl.close();}
    if(!result)throw Error();
    console.log("Verified shop",result.shopName);
  }else if(action==="review"){
    const snapshot=reviewEtsy(read("etsy-review.json"));
    console.log(JSON.stringify(snapshot,null,2));
    console.log("Inspect etsy.pdf and preview.jpg. Requesting this exact publication creates a Finance request. Final approval can cause a real Etsy listing fee.");
  }else if(action==="request"||action==="enable"){
    if(!process.stdin.isTTY)throw Error();
    const reader=createInterface({input:process.stdin,output:process.stdout});
    try{
      const fingerprint=await reader.question(action==="enable"?
        "Enter the exact reviewed fingerprint to enable real publication and Etsy fees across restarts. ":"Enter the reviewed fingerprint to request this publication and its fee in Finance. ");
      const result=action==="enable"?await withFleetLock(fleetDirectory(),"etsy",async()=>{
        if(reviewEtsy(read("etsy-review.json")).fingerprint!==fingerprint.trim())throw Error();
        setEtsyLive(fingerprint.trim());
        return etsyStatus();
      }):await requestEtsy(read("etsy-review.json"),fingerprint.trim());
      if(!result)throw Error();
      console.log(result);
    }finally{reader.close();}
  }else throw Error();
}catch{
  console.error("Etsy action unavailable. Check the seller guide, private files, current approvals and account connection. No automatic retry.");
  process.exitCode=1;
}
