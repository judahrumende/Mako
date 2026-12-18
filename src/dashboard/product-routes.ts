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
import { workspacePage } from "./workspace-shell.js";
import { readFinancePayments } from "../manual-finance.js";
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
  <title>Download offers</title><style nonce="${nonce}">
  :root{color-scheme:light dark;font:17px/1.55 system-ui}*{box-sizing:border-box}body{max-width:44rem;margin:6vh auto;padding:1rem}
  main,#order:not(:empty){border:1px solid #8886;border-radius:20px;padding:clamp(1rem,4vw,2rem)}
  h1,h2{line-height:1.2;overflow-wrap:anywhere}label{display:block;margin:1rem 0;font-weight:600}
  input:not([type=checkbox]),textarea{display:block;width:100%;font:inherit;padding:.65rem;border:1px solid #888;border-radius:10px;margin-top:.35rem}
  textarea{min-height:9rem}button{font:600 1rem system-ui;border:1px solid #888;border-radius:24px;padding:.7rem 1.15rem;margin:.3rem .4rem .3rem 0;cursor:pointer}
  button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #648aff;outline-offset:2px}
  .muted{opacity:.8}.invoice{white-space:pre-wrap;overflow-wrap:anywhere}a{color:inherit}#status:empty{display:none}
  </style>
  <main id="main">${content}</main><p id="status" role="status"></p><section id="order" aria-label="Your order"></section>
  <script nonce="${nonce}">
  const main=document.querySelector('#main'),statusLine=document.querySelector('#status'),order=document.querySelector('#order');
  let token=location.hash.slice(1);
  function add(tag,text,cls){const n=document.createElement(tag);n.textContent=text;if(cls)n.className=cls;order.append(n);return n}
  async function post(path,body){const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error('Request unavailable. Check your order link or the supplied input.');return r.json()}
  async function refresh(){if(!token)return;const v=await post('view',{token});main.hidden=true;order.replaceChildren();statusLine.textContent='';
    function button(label,fn){const b=add('button',label);b.type='button';b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){statusLine.textContent=e.message}finally{b.disabled=false}}}
    add('h1','Your order');add('p','Keep this private address to return to your order.','muted');
    if(v.reversed){add('p','The bank receipt was reversed. File access has ended.');button('Refresh order',refresh);return}
    if(v.quote){
      add('h2',v.quote.product);add('p',v.quote.brand);add('p',v.quote.scope);
      add('p','AUD $'+(v.quote.priceCents/100).toFixed(2)+' · Due '+v.quote.dueDate+' (UTC)');
      if(!v.accepted)button('Accept exact quote',async()=>{await post('accept',{token,hash:v.hash,confirmed:true});await refresh()});
      else add('p','Quote accepted.');
    }else add('p','Awaiting quote approval.');
    if(v.invoice){add('h2','Invoice and payment details');add('p',v.invoice,'invoice')}
    if(v.ready)button('Download file',async()=>{const f=await post('download',{token});const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([f.content],{type:f.mime}));a.download=f.filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);statusLine.textContent='Download started.'});
    else if(v.accepted)add('p','The file will be available after the bank receipt is confirmed.','muted');
    button('Refresh order',refresh);
  }
  document.querySelector('#enquiry')?.addEventListener('submit',async e=>{e.preventDefault();const submit=e.target.querySelector('button');submit.disabled=true;
    try{const f=new FormData(e.target);const r=await post('enquiry',{copyId:${JSON.stringify(id??"")},buyer:f.get('buyer'),email:f.get('email'),input:f.get('input'),permission:f.has('permission')});token=r.token;location.hash=token;await refresh();statusLine.textContent='Keep this private link to return to your order.'}catch(err){statusLine.textContent=err.message}finally{submit.disabled=false}});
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
      return send(response,200,workspacePage("Settings", `<link rel="stylesheet" href="/product-workflows.css">
      <div class="product-workflows"><header class="ws-heading"><div><h1>Product workflows</h1>
      <p>Prepare a download, review buyer quotes and confirm settlement before delivery.</p></div>
      <a class="button button-quiet" href="/settings#products">Back to Settings</a></header>
      <p id="result" role="status" aria-live="polite"></p><div id="app"></div></div>`, "product-workflows.js")
      .replace("<title>Settings · Archipelago</title>","<title>Product workflows · Archipelago</title>"),"text/html; charset=utf-8");
    }
    if((pathname==="/product-workflows.js" || pathname==="/product-workflows.css") && request.method==="GET"){
      if(!localReadOrMutation(request))return sendJson(response,403,{error:"Local access only."});
      const {readFile}=await import("node:fs/promises");
      const css=pathname.endsWith(".css");
      return send(response,200,await readFile(new URL("./public/"+(css?"product-workflows.css":"product-workflows.js"),import.meta.url)),css?"text/css; charset=utf-8":"text/javascript; charset=utf-8");
    }
    if(pathname!=="/api/product-workflows")return false;
    if(!localReadOrMutation(request))return sendJson(response,403,{error:"Local access only."});
    try{
      if(request.method==="GET"){
        const workspace=productWorkspace();
        const enquiries=workspace.enquiries.map(q=>{
          const copy=workspace.copies.find(c=>c.id===q.copyId);
          const amount=copy?.plan.productTerms?.priceCents;
          const paid=q.reference&&typeof amount==="number" ? readFinancePayments(f=>f.exactPayment({
            reference:q.reference!,agent:"chief-of-staff",amountCents:amount,rail:"bank"
          })) : false;
          return {...q,paid:!!paid};
        });
        return sendJson(response,200,{...workspace,enquiries,listener:!!starting,configured:!!config(),origin:config()?.origin??null});
      }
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
