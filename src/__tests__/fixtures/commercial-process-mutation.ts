// Start the real dashboard and buyer listener against the same disposable home.
// The interval clock is held while the ordinary startup review completes.
import {createDashboardServer} from "../../dashboard/server.js";
import {createDeliveryServer} from "../../dashboard/service-delivery.js";
import {commercialTick} from "../../dashboard/commercial-operation.js";
import {salesTick} from "../../dashboard/sales-service.js";
import {planCommand} from "../../commerce/business-copies.js";
import {configureBusinessInbox} from "../../commerce/business-sellers.js";
import "./commercial-fixture-clock.js";

const network=globalThis.fetch,bridge=process.env.FIXTURE_BRIDGE;
if(!bridge || !/^http:\/\/127\.0\.0\.1:\d+$/.test(bridge))throw Error("Missing isolated bridge");
const interval=globalThis.setInterval;
globalThis.setInterval=((..._args:Parameters<typeof setInterval>)=>interval(()=>{},2147483647).unref()) as typeof setInterval;
globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.hostname==="127.0.0.1" && url.protocol==="http:"){
    // Startup review and ticks can outlast the server’s HTTP keep-alive window.
    // Use fresh sockets so the next observation cannot race an idle close.
    const headers=new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("connection","close");
    return network(input,{...init,headers});
  }
  if(!["https://api.stripe.com","https://api.openai.com","https://backend.composio.dev"].includes(url.origin))
    throw Error("External fetch disabled in mutation fixture");
  const response=await network(bridge+"/provider",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({url:url.href,method:init?.method??"GET",headers:Object.fromEntries(new Headers(init?.headers)),
      body:init?.body===undefined?undefined:String(init.body)})});
  if(!response.ok)throw Error("Provider bridge failed "+await response.text());
  const result=await response.json() as {status:number;headers:Record<string,string>;body:string};
  return new Response(result.body,{status:result.status,headers:result.headers});
};
let startupComplete!:(errors:unknown[])=>void;
const startup=new Promise<void>((resolve,reject)=>startupComplete=errors=>
  errors.length?reject(Error("Dashboard startup review failed: "+errors.map(String).join(", "))):resolve());
const owner=createDashboardServer({onStartupReviewComplete:startupComplete});
const buyer=createDeliveryServer("https://buyer.example.invalid");
async function listen(server:import("node:http").Server){
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("No listener");
  return "http://127.0.0.1:"+address.port;
}
try{
  const origin=await listen(owner),buyerOrigin=await listen(buyer);
  await startup;
  const status=await (await fetch(origin+"/api/commercial-operation")).json() as
    {enabled:boolean;running:boolean;report?:{error?:string}|null};
  if(status.enabled && status.report?.error)throw Error("Commercial startup review failed: "+status.report.error);
  if(status.running && !status.report)throw Error("Commercial startup review did not complete");
  const request=JSON.parse(process.argv[2]??"null") as
    {kind:"owner"|"buyer"|"tick"|"plan"|"inbox";path:string;body:Record<string,unknown>}|null;
  if(!request || !request.path.startsWith("/"))throw Error("Invalid request");
  const result=(body:unknown)=>console.log("MUTATION "+JSON.stringify({
    status:200,headers:{"content-type":"application/json"},body:JSON.stringify(body)}));
  if(request.kind==="tick"){
    if(request.body.name==="commercial")await commercialTick();
    else if(request.body.name==="sales")await salesTick();
    else throw Error("Unknown tick");
    const after=await (await fetch(origin+"/api/commercial-operation")).json() as {enabled:boolean;report?:{error?:string}};
    if(after.enabled && after.report?.error)throw Error("Commercial tick failed: "+after.report.error);
    result({ok:true});
  }else if(request.kind==="plan"){
    result(JSON.parse(planCommand(request.body,()=>{})));
  }else if(request.kind==="inbox"){
    configureBusinessInbox(String(request.body.id),String(request.body.account),request.body.approved===true);
    result({ok:true});
  }else{
    // Confirmation is signed by the running process. Re-read it only for the
    // exact revision the owner approved before restarting.
    if(request.kind==="owner" && request.path==="/api/commercial-operation" && request.body.action==="start"){
      const current=await (await fetch(origin+request.path)).json() as {revision:number;confirmation:string};
      if(current.revision!==request.body.revision || request.body.confirmed!==true)throw Error("Startup approval changed");
      request.body.confirmation=current.confirmation;
    }
    if(request.kind==="owner" && request.path==="/api/commercial-operation" && request.body.action==="readiness-confirm"){
      const current=await (await fetch(origin+request.path)).json() as {readiness:{items:{id:string;confirmation:string}[]}};
      const item=current.readiness.items.find(i=>i.id===request.body.id);
      if(!item || request.body.confirmed!==true)throw Error("Readiness approval changed");
      request.body.confirmation=item.confirmation;
    }
    const response=await fetch((request.kind==="owner"?origin:buyerOrigin)+request.path,{
      method:"POST",headers:{origin:request.kind==="owner"?origin:"https://buyer.example.invalid",
        "content-type":"application/json"},body:JSON.stringify(request.body)});
    console.log("MUTATION "+JSON.stringify({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()}));
  }
}finally{
  owner.closeAllConnections();buyer.closeAllConnections();
  owner.close();buyer.close();
}
