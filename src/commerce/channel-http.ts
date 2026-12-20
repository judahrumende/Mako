import type {ChannelEvidence} from "./channel-evidence.js";

export const day=86400000;
export const text=(x:unknown,max=400)=>typeof x==="string" && !/[\x00-\x1f\x7f@]/.test(x) && x.length<=max?x.trim():"";
export const validDate=(t:number,now:number)=>Number.isSafeInteger(t)&&t>now-30*day&&t<=now;
export function record(x:unknown):Record<string,unknown>{
  return typeof x==="object" && x && !Array.isArray(x)?x as Record<string,unknown>:{};
}
export function selectRows(input:unknown,parse:(row:Record<string,unknown>)=>ChannelEvidence|undefined){
  if(!Array.isArray(input)||input.length>500)throw Error("Unexpected discovery response.");
  const rows=new Map<string,ChannelEvidence>();
  for(const item of input){
    const row=parse(record(item));
    if(row)rows.set(row.id,row);
  }
  return [...rows.values()];
}
export async function feedJson(url:string,signal:AbortSignal){
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),
    headers:{accept:"application/json","user-agent":"Mako-PublicResearch/1.0"}});
  const max=6*1024*1024;
  if(!response.ok || Number(response.headers.get("content-length"))>max || !response.body){
    await response.body?.cancel();
    throw Error("Unavailable public discovery response: "+response.status);
  }
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>max)throw Error("Discovery response too large.");
      parts.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return record(JSON.parse(Buffer.concat(parts).toString("utf8")));
}
