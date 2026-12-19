// Resume an owner operation after the previous application's listeners have
// closed. The provider bridge shares the original fixture's effect counters.
import {createDashboardServer} from "../../dashboard/server.js";
import {createDeliveryServer} from "../../dashboard/service-delivery.js";

const network=globalThis.fetch,bridge=process.env.FIXTURE_BRIDGE;
if(!bridge || !/^http:\/\/127\.0\.0\.1:\d+$/.test(bridge))throw Error("Missing isolated bridge");
const interval=globalThis.setInterval;
globalThis.setInterval=((..._args:Parameters<typeof setInterval>)=>interval(()=>{},2147483647).unref()) as typeof setInterval;
globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.origin.startsWith("http://127.0.0.1:"))return network(input,init);
  if(!["https://api.stripe.com","https://api.openai.com","https://backend.composio.dev"].includes(url.origin))
    throw Error("External fetch disabled in mutation fixture");
  const response=await network(bridge+"/provider",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({url:url.href,method:init?.method??"GET",headers:Object.fromEntries(new Headers(init?.headers)),
      body:init?.body===undefined?undefined:String(init.body)})});
  if(!response.ok)throw Error("Provider bridge failed "+await response.text());
  const result=await response.json() as {status:number;headers:Record<string,string>;body:string};
  return new Response(result.body,{status:result.status,headers:result.headers});
};
const owner=createDashboardServer();
owner.removeAllListeners("listening");
const buyer=createDeliveryServer("https://buyer.example.invalid");
async function listen(server:import("node:http").Server){
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("No listener");
  return "http://127.0.0.1:"+address.port;
}
try{
  const origin=await listen(owner);
  await listen(buyer);
  const reference=process.argv[2];
  if(!reference)throw Error("Missing reference");
  const statuses:number[]=[];
  for(let i=0;i<2;i++){
    const response=await fetch(origin+"/api/commercial-operation/services",{method:"POST",
      headers:{origin,"content-type":"application/json"},
      body:JSON.stringify({action:"reconcile-checkout",reference,approved:true})});
    if(!response.ok)throw Error("Reconciliation failed "+response.status+" "+await response.text());
    statuses.push(response.status);
  }
  console.log("MUTATION "+JSON.stringify({statuses}));
}finally{
  owner.closeAllConnections();buyer.closeAllConnections();
  owner.close();buyer.close();
}
