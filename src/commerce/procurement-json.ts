export async function procurementJson(url:URL,signal:AbortSignal){
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),
    headers:{accept:"application/json","user-agent":"Mako-PublicProcurement/1.0"}});
  if(!response.ok)throw Error("Procurement source returned HTTP "+response.status);
  const max=8*1024*1024;
  if(Number(response.headers.get("content-length")??0)>max){
    await response.body?.cancel();throw Error("Procurement response too large.");
  }
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty procurement response.");
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>max)throw Error("Procurement response too large.");
      chunks.push(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
export const procurementRecord=(v:unknown):Record<string,unknown>|undefined=>
  v!==null && typeof v==="object" && !Array.isArray(v)?v as Record<string,unknown>:undefined;
export const procurementText=(v:unknown,max:number)=>typeof v==="string"?
  v.replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,max):"";
export const procurementDay=86400000;
