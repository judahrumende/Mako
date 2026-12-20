import {writeFileSync} from "node:fs";
import {registryFeeds} from "../src/commerce/registry-feeds.ts";

const output=process.argv[2];
const results={};
for(const [name,read] of Object.entries(registryFeeds)){
  try{
    const rows=await read(AbortSignal.timeout(100000));
    results[name]=rows;
    console.log(name,rows.length);
  }catch(error){
    console.error(name,error instanceof Error?error.message:"Unavailable");
    process.exitCode=1;
  }
}
if(output)writeFileSync(output,JSON.stringify(results),{mode:0o600});
