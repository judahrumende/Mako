// Read the public interfaces from a new dashboard process against the same
// disposable home. No provider requests are permitted from this process.
import {createDashboardServer} from "../../dashboard/server.js";
import {createDeliveryServer} from "../../dashboard/service-delivery.js";
import "./commercial-fixture-clock.js";
// Hold the scheduler clock while observing a freshly started application.
const interval=globalThis.setInterval;
globalThis.setInterval=((..._args:Parameters<typeof setInterval>)=>interval(()=>{},2147483647).unref()) as typeof setInterval;
const network=globalThis.fetch;
globalThis.fetch=async(input,init)=>{
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(input)))throw Error("External fetch disabled in snapshot");
  return network(input,init);
};
const owner=createDashboardServer();
// A snapshot observes the saved state without advancing the scheduler clock.
owner.removeAllListeners("listening");
const buyer=createDeliveryServer("https://buyer.example.invalid");
async function listen(server:import("node:http").Server){
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("No listener");
  return "http://127.0.0.1:"+address.port;
}
try{
  const o=await listen(owner),b=await listen(buyer);
  const read=async(path:string)=>{const response=await fetch(o+path);if(!response.ok)throw Error(path+" "+response.status);return response.json();};
  const result:{services:unknown;scoreboard:unknown;live:unknown;buyer?:unknown;finder?:unknown}={
    services:await read("/api/commercial-operation/services"),
    scoreboard:await read("/api/portfolio-scoreboard"),
    live:await read("/api/mako-live")
  };
  if(process.env.SNAPSHOT_BUSINESS)result.finder=await read("/api/commercial-operation/finders?businessId="+encodeURIComponent(process.env.SNAPSHOT_BUSINESS));
  if(process.argv[2]){
    const response=await fetch(b+"/order/status",{method:"POST",headers:{"content-type":"application/json",origin:"https://buyer.example.invalid"},
      body:JSON.stringify({token:process.argv[2]})});
    if(!response.ok)throw Error("Buyer status "+response.status);
    result.buyer=await response.json();
  }
  console.log("SNAPSHOT "+JSON.stringify(result));
}finally{
  owner.closeAllConnections();buyer.closeAllConnections();
  owner.close();buyer.close();
}
