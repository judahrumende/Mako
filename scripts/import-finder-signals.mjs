// Stream an owner-reviewed, Business-specific JSONL file in replay-safe chunks.
import {createReadStream} from "node:fs";
import {createInterface} from "node:readline";
import {importSignalSnapshot} from "../src/commerce/discovery-source-signals.ts";
import {finderAssignment} from "../src/commerce/customer-finder.ts";

const [businessId,file,permission,attribution,confirm,...extra]=process.argv.slice(2);
if(!businessId || !file || !permission?.trim() || !attribution?.trim() ||
   confirm!=="--confirm-research" || extra.length){
  throw Error("Usage: node --import tsx scripts/import-finder-signals.mjs BUSINESS FILE.jsonl PERMISSION ATTRIBUTION --confirm-research");
}
let batch=[],line=0;
const totals={accepted:0,duplicates:0,rejected:0,withdrawn:0,expired:0};
function flush(){
  if(!batch.length)return;
  if(finderAssignment(businessId)?.status!=="active")throw Error("Active funded Finder required.");
  const result=importSignalSnapshot({businessId,permission,attribution,confirmed:true,records:batch});
  for(const key of Object.keys(totals))totals[key]+=result[key];
  batch=[];
}
try {
  for await(const raw of createInterface({input:createReadStream(file),crlfDelay:Infinity})){
    line++;
    if(!raw.trim())continue;
    if(raw.length>16384)throw Error("Signal record too large.");
    let row;
    try{row=JSON.parse(raw);}catch{throw Error("Malformed JSON record.");}
    if(row?.businessId!==businessId)throw Error("Business ID mismatch.");
    batch.push(row);
    if(batch.length===500)flush();
  }
  flush();
  console.log(JSON.stringify({businessId,lines:line,imported:totals}));
}catch(error){
  console.error(JSON.stringify({businessId,readThroughLine:line,committed:totals}));
  throw error;
}
