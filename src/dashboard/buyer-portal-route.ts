import {randomBytes} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import {acceptBuyerDelivery,buyerCorrectionQueue,buyerStatus,releaseBuyerCorrection,requestBuyerCorrection} from "../commerce/buyer-portal.js";
import {localReadOrMutation,readJsonBody,sendJson,type RouteContext} from "./dashboard-http.js";

function json(res:ServerResponse,status:number,value:unknown){
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
  res.end(JSON.stringify(value));
}
function page(res:ServerResponse){
  const nonce=randomBytes(20).toString("base64");
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"private, no-store",
    "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow",
    "Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
  res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Your order · Mako</title><style nonce="${nonce}">
  :root{color-scheme:light dark;font:16px system-ui}body{margin:0}main{max-width:38rem;margin:8vh auto;padding:1.5rem}
  h1{letter-spacing:-.04em}dl{display:grid;grid-template-columns:1fr 1fr;gap:.7rem}dd{margin:0}
  button,textarea{font:inherit}button{padding:.65rem 1.2rem;border-radius:2rem;cursor:pointer}
  textarea{display:block;width:95%;min-height:5rem;margin:1rem 0}section{margin:1.5rem 0}
  </style><main><h1>Your order</h1><p id="service"></p><dl id="details"></dl>
  <section><button id="download" disabled>Download file</button> <button id="accept" disabled>Accept delivery</button></section>
  <section><h2>Request a correction</h2><form id="form"><label for="message">Describe the defect in the agreed deliverable</label>
  <textarea id="message" maxlength="2000" required></textarea><button>Submit request</button></form></section>
  <p role="status" id="notice"></p></main><script nonce="${nonce}">
  const token=location.hash.slice(1),notice=document.querySelector('#notice'),download=document.querySelector('#download'),
    accept=document.querySelector('#accept'),form=document.querySelector('#form');let state,key;
  async function call(path,extra={}){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({token,...extra})});if(!r.ok)throw Error();return r;}
  async function refresh(){state=await (await call('/order/status')).json();
    document.querySelector('#service').textContent=state.service;
    const details=document.querySelector('#details');details.replaceChildren();
    for(const [label,value] of [['Payment',state.payment],['Processing',state.processing],['Availability',state.availability],
      ['Correction',state.correction],['Delivery acceptance',state.acceptance],['Support',state.support]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;details.append(dt,dd);}
    download.disabled=state.availability!=='available';accept.disabled=download.disabled||state.acceptance==='accepted';
    form.querySelector('button').disabled=download.disabled||state.support==='open';
  }
  function fail(){notice.textContent='This order is unavailable or the request could not be completed. Check your link and try again.';}
  download.onclick=async()=>{download.disabled=true;try{const r=await call('/download');const a=document.createElement('a');
    a.href=URL.createObjectURL(await r.blob());a.download=r.headers.get('Content-Disposition').split('"')[1];a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);notice.textContent='Download started.';await refresh();}catch{fail();download.disabled=false;}};
  accept.onclick=async()=>{try{await call('/order/accept',{version:state.version});notice.textContent='Delivery acceptance recorded.';await refresh();}catch{fail();}};
  form.onsubmit=async e=>{e.preventDefault();try{key??=crypto.randomUUID();await call('/order/correction',
    {key,message:document.querySelector('#message').value});key=undefined;form.reset();notice.textContent='Correction request received.';await refresh();}catch{fail();}};
  refresh().catch(fail);
  </script></html>`);
}
export async function buyerPortalRequest(req:IncomingMessage,res:ServerResponse,origin:string){
  if(req.method==="GET" && (req.url==="/order" || req.url==="/download")){page(res);return true;}
  if(!["/order/status","/order/correction","/order/accept"].includes(req.url??""))return false;
  if(req.method!=="POST" || req.headers.origin!==origin){json(res,404,{error:"Unavailable"});return true;}
  try{
    const b=await readJsonBody(req,8192) as Record<string,unknown>;
    const token=b.token as string;
    const result=req.url==="/order/status"?buyerStatus(token):
      req.url==="/order/correction"?requestBuyerCorrection(token,b.key,b.message):acceptBuyerDelivery(token,b.version);
    json(res,200,result);
  }catch{json(res,404,{error:"Unavailable"});}
  return true;
}
export async function buyerPortalOwnerRoute({request,response,pathname}:RouteContext){
  if(pathname!=="/api/commercial-operation/buyer-corrections")return false;
  if(!localReadOrMutation(request) || !["GET","POST"].includes(request.method??"")){
    sendJson(response,403,{error:"Local owner access required."});return true;
  }
  try{
    if(request.method==="GET")sendJson(response,200,{requests:buyerCorrectionQueue()});
    else {
      const b=await readJsonBody(request,410000) as Parameters<typeof releaseBuyerCorrection>[0];
      sendJson(response,200,releaseBuyerCorrection(b));
    }
  }catch{sendJson(response,409,{error:"Check the Business, correction, rights and active settlement."});}
  return true;
}
