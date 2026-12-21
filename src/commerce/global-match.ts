import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {Worker} from "node:worker_threads";
import {availableParallelism} from "node:os";
import type {GlobalNotice} from "./global-notice.js";

function shard(texts:string[],signal:AbortSignal){
  const dev=import.meta.url.endsWith(".ts");
  const entry=new URL("./global-match-worker."+(dev?"ts":"js"),import.meta.url);
  // Source runs use the installed TypeScript loader. Compiled workers use
  // ordinary ESM and have no runtime dependency on tsx.
  const url=dev?new URL("data:text/javascript,"+encodeURIComponent(
    'import {tsImport} from '+JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)+
    ';await tsImport('+JSON.stringify(entry.href)+','+JSON.stringify(import.meta.url)+');')):entry;
  const worker=new Worker(url,{workerData:texts,execArgv:[],env:{}});
  return new Promise<(string|undefined)[]>((resolve,reject)=>{
    const abort=()=>reject(Error("Matching interrupted."));
    signal.addEventListener("abort",abort,{once:true});
    worker.once("message",resolve);
    worker.once("error",reject);
    worker.once("exit",()=>{signal.removeEventListener("abort",abort);reject(Error("Matching worker exited without results."));});
    if(signal.aborted)abort();
  }).finally(()=>worker.terminate());
}

export async function parallelOffers(rows:readonly GlobalNotice[],signal:AbortSignal){
  signal.throwIfAborted();
  const workers=Math.min(4,availableParallelism(),rows.length);
  const groups=Array.from({length:workers},()=>[] as string[]);
  rows.forEach((r,i)=>groups[i%workers].push(r.title));
  const result=await Promise.all(groups.map(group=>shard(group,signal)));
  return {workers,offers:rows.map((_,i)=>result[i%workers][Math.floor(i/workers)])};
}
