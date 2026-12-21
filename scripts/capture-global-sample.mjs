// New folder only. Never mix failed reads with a previous capture.
import {mkdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {globalFetchers} from "../src/commerce/global-refresh.ts";
const folder=process.argv[2];
if(!folder)throw Error("Pass a new directory path.");
mkdirSync(folder,{mode:0o700});
const signal=AbortSignal.timeout(150000);
await Promise.all(Object.entries(globalFetchers).map(async ([name,fetchFeed])=>{
  try{
    const rows=await fetchFeed(signal);
    writeFileSync(join(folder,"mako-"+name+".json"),JSON.stringify(rows),{mode:0o600,flag:"wx"});
    console.log(name,rows.length);
  }catch(e){console.error(name,e.message);process.exitCode=1;}
}));
