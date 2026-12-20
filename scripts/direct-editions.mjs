import {proofs} from "./edition-proofs.mjs";
import {draftRows,decideDraft,verifyDraft} from "../src/commerce/edition-drafts.ts";
import {fulfilService} from "../src/commerce/service-catalog.ts";
import {mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fleetDirectory} from "../src/fleet-paths.ts";
// This local command alone grants or withdraws direct edition publication.
import {createInterface} from "node:readline/promises";
import {editionReview,editionStatus,setEditionPublishing} from "../src/commerce/edition-publication.ts";
const action=process.argv[2]??"status";
try{
  if(action==="status")console.log(JSON.stringify(editionStatus(process.argv[3]),null,2));
  else if(action==="pause"){
    setEditionPublishing(null);
    console.log("Direct editions paused. Standard offers and existing orders remain separate.");
  }else if(action==="drafts"){
    const {binding}=editionReview();
    const drafts=draftRows(binding,false);
    if(!drafts.length)console.log("No new drafts.");
    const reader=createInterface({input:process.stdin,output:process.stdout});
    try{
      for(const row of drafts){
        verifyDraft(row);
        const result=fulfilService(row.serviceId,row.input);
        const dir=join(fleetDirectory(),"edition-review",row.key);
        mkdirSync(dir,{recursive:true,mode:0o700});
        const path=join(dir,result.filename+".txt");
        writeFileSync(path,result.content,{mode:0o600});
        console.log(JSON.stringify({template:row.serviceId,title:row.title,summary:row.summary,input:row.input,preview:path},null,2));
        if(!process.stdin.isTTY)continue;
        const action=await reader.question("Check the private text preview, rights, privacy and accuracy. Type APPROVE to add to the release queue, REJECT to discard or Return to skip. ");
        if(action==="APPROVE"||action==="REJECT"){
          if(editionReview().binding!==binding)throw Error();
          decideDraft(binding,row.key,action==="APPROVE");
        }
      }
    }finally{reader.close();}
  }else if(action==="review"){
    const {products,binding}=editionReview();
    const index=proofs(join(fleetDirectory(),"edition-review",binding),products.map(p=>p.id));
    console.log("Private file index",index);
    for(const p of products){
      console.log("\n"+p.id+" · AUD $"+(p.priceCents/100).toFixed(2));
      for(const e of p.editions)console.log("  "+(e.idx+1)+". "+e.title+" ("+e.format+") — "+e.summary);
    }
    console.log("\n"+products.length+" templates. This permits automatic releases of these editions on the configured buyer site. No extra spending, messages or third-party publication.");
    console.log("Review the files first",index);
    if(process.stdin.isTTY){
      const reader=createInterface({input:process.stdin,output:process.stdout});
      try{
        if(await reader.question("Type PUBLISH to approve this collection, or press Return to leave unchanged. ")==="PUBLISH"){
          setEditionPublishing(binding);
          console.log("Saved. The running dashboard will check eligibility on its next commercial review.");
        }
      }finally{reader.close();}
    }
  }else throw Error();
}catch{
  console.error("Check seller identity, approved download selection, catalogue and active commercial mandate.");
  process.exitCode=1;
}
