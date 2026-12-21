import {readFileSync,statSync} from "node:fs";
import {importOrganisationCsv} from "../src/commerce/organisation-csv.ts";

const [mappingPath,csvPath,confirm,skipText,limitText]=process.argv.slice(2);
if(!mappingPath || !csvPath || confirm!=="--confirm-permitted-import")
  throw Error("Pass a mapping JSON file, CSV file and --confirm-permitted-import [skip] [limit].");
if(statSync(mappingPath).size>65536)throw Error("Mapping exceeds 64 KiB.");
const mapping=JSON.parse(readFileSync(mappingPath,"utf8"));
// The command flag is the operator's explicit confirmation of the mapping.
const result=await importOrganisationCsv(csvPath,{...mapping,confirmed:true},{
  skip:skipText===undefined?0:Number(skipText),limit:limitText===undefined?1000000:Number(limitText)
});
console.log(JSON.stringify(result,null,2));
