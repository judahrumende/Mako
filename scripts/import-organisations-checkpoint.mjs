import {readFileSync,statSync} from "node:fs";
import {resolve} from "node:path";
import {importOrganisationCheckpoint} from "../src/commerce/organisation-import-checkpoint.ts";
const [mapping,csv,checkpoint,confirm,maxRows]=process.argv.slice(2);
if(!mapping||!csv||!checkpoint||confirm!=="--confirm-permitted-import"||resolve(mapping)===resolve(checkpoint))
  throw Error("Pass mapping, CSV, private checkpoint path and --confirm-permitted-import [maxRows].");
if(statSync(mapping).size>65536)throw Error("Mapping exceeds 64 KiB.");
const config=JSON.parse(readFileSync(mapping,"utf8"));
console.log(JSON.stringify(await importOrganisationCheckpoint(csv,{...config,confirmed:true},checkpoint,
  maxRows===undefined?10000000:Number(maxRows)),null,2));
