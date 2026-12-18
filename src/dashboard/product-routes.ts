import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import {
  acceptProductQuote, approveProductCopy, approveProductQuote, buyerProductView, chiefProductReview,
  confirmProductPayment, downloadProduct, draftProductQuote, fulfilProduct, issueProductInvoice,
  productWorkspace, publicProducts, quoteDigest, recordProductOutcome, reverseProductPayment,
  saveProductCopy, submitProductEnquiry
} from "../commerce/product-workflow.js";
import { localReadOrMutation, readJsonBody, sendJson, send, type RouteContext } from "./dashboard-http.js";
import { products } from "../commerce/products/index.js";
import { productReadiness } from "../commerce/product-readiness-local.js";

const esc=(s:unknown)=>String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
function config(){
  const port=Number(process.env.ARCHIPELAGO_PRODUCT_PORT);
  let url:URL;
  try{url=new URL(process.env.ARCHIPELAGO_PRODUCT_ORIGIN??"");}catch{return null;}
  if(!Number.isInteger(port)||port<1024||port>65535||url.protocol!=="https:"||url.href!==url.origin+"/")return null;
  return {port,origin:url.origin};
}
function fields(v:unknown):Record<string,unknown>{
  if(!v||typeof v!=="object"||Array.isArray(v))throw Error("Invalid request.");
  return v as Record<string,unknown>;
}
function buyerPage(id?:string){
  const all=publicProducts();
  const p=all.find(p=>p.id===id);
  if(id&&!p)throw Error("Unavailable.");
  const content=p?`<h1>${esc(p.name)}</h1><p>${esc(p.brand)} · A$${(p.priceCents/100).toFixed(2)}</p>
    <p>${esc(p.scope)}</p><p>${esc(p.inputGuide)}</p>
    <form id="enquiry"><label>Your name <input name="buyer" required maxlength="100"></label>
    <label>Email <input name="email" type="email" required></label>
    <label>Authorised input <textarea name="input" required maxlength="65536"></textarea></label>
    <label><input name="permission" type="checkbox" required> I have permission to use this material for this order.</label>
    <button>Request quote</button></form>`:
    `<h1>Download offers</h1>${all.map(p=>`<p><a href="/services/${p.id}">${esc(p.brand)} · ${esc(p.name)}</a> · A$${(p.priceCents/100).toFixed(2)}</p>`).join("")}`;
  const nonce=randomBytes(18).toString("base64");
  const html=`<!doctype html><html lang="en-AU"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Download offers</title><style nonce="${nonce}">:root{color-scheme:light dark;font:17px system-ui}body{max-width:40rem;margin:8vh auto;padding:1rem;line-height:1.5}label{display:block;margin:1rem 0}input:not([type=checkbox]),textarea{display:block;width:100%;box-sizing:border-box;font:inherit;padding:.5rem}textarea{min-height:8rem}button{font:inherit;border-radius:2rem;padding:.6rem 1.2rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
  <main id="main">${content}</main><p id="status" role="status"></p><section id="order"></section>
  <script nonce="${nonce}">
  const main=document.querySelector('#main'),statusLine=document.querySelector('#status'),order=document.querySelector('#order');
  let token=location.hash.slice(1);
  async function post(path,body){const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error('Request unavailable. Check your order link.');return r.json()}
  async function refresh(){if(!token)return;main.hidden=true;order.replaceChildren();const v=await post('view',{token});
    const pre=document.createElement('pre');pre.textContent=v.quote?JSON.stringify(v.quote,null,2):'Awaiting quote approval.';order.append(pre);
    function button(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=()=>fn().catch(e=>statusLine.textContent=e.message);order.append(b)}
    if(v.quote&&!v.accepted)button('Accept exact quote',async()=>{await post('accept',{token,hash:v.hash,confirmed:true});await refresh()});
    if(v.invoice){const x=document.createElement('pre');x.textContent=v.invoice;order.append(x)}
    if(v.ready)button('Download file',async()=>{const f=await post('download',{token});const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([f.content],{type:f.mime}));a.download=f.filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)});
    button('Refresh order',refresh);
  }
  document.querySelector('#enquiry')?.addEventListener('submit',async e=>{e.preventDefault();try{const f=new FormData(e.target);const r=await post('enquiry',{copyId:${JSON.stringify(id??"")},buyer:f.get('buyer'),email:f.get('email'),input:f.get('input'),permission:f.has('permission')});token=r.token;location.hash=token;statusLine.textContent='Keep this private link to return to your order.';await refresh()}catch(err){statusLine.textContent=err.message}});
  if(token)refresh().catch(e=>statusLine.textContent=e.message);
  </script></html>`;
  return {html,nonce};
}
export function productRoutes(){
  let listener:Server|undefined;
  let starting:Promise<unknown>|undefined;
  async function start(){
    const c=config(); if(!c)throw Error("Configure ARCHIPELAGO_PRODUCT_PORT and an HTTPS ARCHIPELAGO_PRODUCT_ORIGIN first.");
    if(starting)return starting;
    listener=createServer(async(req,res)=>{
      try{
        const path=new URL(req.url??"/","http://127.0.0.1").pathname;
        if(req.method==="GET"&&(path==="/"||path==="/services"||/^\/services\/[0-9a-f-]{36}$/.test(path))){
          const {html,nonce}=buyerPage(path.startsWith("/services/")?path.slice(10):undefined);
          res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer",
            "X-Content-Type-Options":"nosniff","Content-Security-Policy":`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`});
          res.end(html);return;
        }
        if(req.method!=="POST"||req.headers.origin!==c.origin)throw Error("Unavailable.");
        const b=fields(await readJsonBody(req,100000));
        const result=path==="/api/enquiry"?submitProductEnquiry(b):
          path==="/api/view"?buyerProductView(b.token):
          path==="/api/accept"?acceptProductQuote(b.token,b.hash,b.confirmed):
          path==="/api/download"?downloadProduct(b.token):null;
        if(!result)throw Error("Unavailable.");
        sendJson(res,200,result);
      }catch{sendJson(res,404,{error:"Record unavailable or request could not be verified."});}
    });
    starting=new Promise((resolve,reject)=>{
      listener!.once("error",e=>{starting=undefined;listener=undefined;reject(e)});
      listener!.listen(c.port,"127.0.0.1",()=>resolve({origin:c.origin,port:c.port}));
    });
    return starting;
  }
  async function owner({request,response,pathname}:RouteContext):Promise<void|false>{
    if(pathname==="/product-workflows" && request.method==="GET"){
      if(!localReadOrMutation(request))return sendJson(response,403,{error:"Local access only."});
      return send(response,200,ownerPage(),"text/html; charset=utf-8");
    }
    if(pathname==="/product-workflows.js" && request.method==="GET"){
      if(!localReadOrMutation(request))return sendJson(response,403,{error:"Local access only."});
      const {readFile}=await import("node:fs/promises");
      return send(response,200,await readFile(new URL("./public/product-workflows.js",import.meta.url)),"text/javascript; charset=utf-8");
    }
    if(pathname!=="/api/product-workflows")return false;
    if(!localReadOrMutation(request))return sendJson(response,403,{error:"Local access only."});
    try{
      if(request.method==="GET")return sendJson(response,200,{...productWorkspace(),listener:!!starting,configured:!!config()});
      if(request.method!=="POST")return sendJson(response,405,{error:"Use GET or POST."});
      const b=fields(await readJsonBody(request,100000));
      let result:unknown;
      switch(b.action){
        case "start": if(b.confirmed!==true)throw Error("Confirm listener startup.");result=await start();break;
        case "save": result=saveProductCopy(b.settings as never);break;
        case "publish": result=approveProductCopy(String(b.id),b.approved as boolean);break;
        case "readiness": result=productReadiness(String(b.template));break;
        case "sample": {const p=products.get(String(b.template));if(!p)throw Error("Unknown product.");result={input:p.example,...p.build(p.example)};break;}
        case "draft": result=draftProductQuote(String(b.id),b.dueDate);break;
        case "quote": result=quoteDigest(String(b.id));break;
        case "approve": result=approveProductQuote(String(b.id),String(b.hash),b.approved as boolean);break;
        case "invoice": result=issueProductInvoice(String(b.id),b.approved as boolean);break;
        case "payment": result=confirmProductPayment(String(b.reference),String(b.statementId),String(b.amountAud),String(b.date),b.approved as boolean);break;
        case "fulfil": result=fulfilProduct(String(b.reference));break;
        case "reverse": result=reverseProductPayment(String(b.reference),String(b.reason),b.approved as boolean);break;
        case "outcome": result=recordProductOutcome(String(b.reference),Number(b.cost),String(b.costEvidence),String(b.acceptance),b.approved as boolean);break;
        default: throw Error("Choose a product action.");
      }
      return sendJson(response,200,result);
    }catch(e){return sendJson(response,400,{error:e instanceof Error?e.message:"Product action failed."});}
  }
  return {owner,close(){listener?.close();listener?.closeAllConnections();}};
}
function ownerPage(){return `<!doctype html><html lang="en-AU"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Product workflows</title>
<link rel="stylesheet" href="/workspace-theme.css"><body><main class="product-workflows"><a href="/settings">Settings</a>
<h1>Product workflows</h1><p>Prepare a branded download, review publication and buyer quotes, then match the bank receipt before fulfilment.</p>
<section id="app"></section><pre id="result" role="status"></pre></main><script type="module" src="/product-workflows.js"></script></body></html>`;}
