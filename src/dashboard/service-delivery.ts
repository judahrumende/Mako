import {refreshReferenceRates} from "../commerce/reference-currencies.js";
import {subscriptionBuyer} from "./subscription-buyer.js";
import { commercialEnabled } from "../commerce/commercial-mandate.js";
import { buyerDocument, buyerDocumentPath } from "../commerce/public-offer.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { mailStatus } from "../sales-mail.js";
import { createServer, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readJsonBody } from "./dashboard-http.js";
import { buyerMilestoneStatus,requestMilestoneCorrection,downloadServiceOrder } from "../commerce/service-orders.js";
import { buyerPortalRequest } from "./buyer-portal-route.js";
import { downloadBuyerOrder } from "../commerce/buyer-portal.js";
import {cancelCustomerCheckout} from "../commerce/customer-checkout.js";

export function deliveryOrigin(){
  try{
    const value=process.env.ARCHIPELAGO_DELIVERY_ORIGIN;
    if(!value)return null;
    const url=new URL(value);
    if(url.protocol!=="https:" || url.href!==url.origin+"/")return null;
    return url.origin;
  }catch{return null;}
}

export function sendArtifact(response:ServerResponse,file:ReturnType<typeof downloadServiceOrder>["file"]){
  if(!/^[a-z0-9.-]+$/i.test(file.filename))throw Error("Invalid filename");
  response.writeHead(200,{
    "Cache-Control":"private, no-store","Content-Type":file.mime+"; charset=utf-8",
    "Content-Disposition":'attachment; filename="'+file.filename+'"',
    "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox",
    "Referrer-Policy":"no-referrer"
  });
  response.end(file.content);
}

// Isolated loopback listener. Only this port may sit behind the buyer HTTPS
// endpoint. Tokens stay in URL fragments until submitted in the request body.
export function createDeliveryServer(origin:string){
  return createServer(async(req,res)=>{
    try{
      if(await subscriptionBuyer(req,res,origin))return;
      if(await buyerPortalRequest(req,res,origin))return;
      // Explicit publication only. Never expose a newly connected address
      // or silently substitute an audit when digital work is unavailable.
      if(req.method==="GET" && req.url && buyerDocumentPath.test(req.url)){
        const address=process.env.ARCHIPELAGO_PUBLIC_SALES_EMAIL;
        if(!address || !commercialEnabled())throw Error();
        const tools=businessSalesStatus();
        const inbox=tools.connected ? (tools.mailboxActive ? tools.email : null) : mailStatus().email;
        if(!inbox || inbox!==address)throw Error();
        if(process.env.VITEST!=="true" && /services\/[a-z0-9-]+/.test(req.url))void refreshReferenceRates();
        const page=buyerDocument(address,origin,req.url);
        res.writeHead(200,{"Content-Type":page.mime+"; charset=utf-8","Cache-Control":"no-store",
          "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"});
        res.end(page.body);
        return;
      }
      if(req.method==="GET" && req.url?.startsWith("/payment-return")){
        const returned=new URL(req.url,"https://buyer.invalid");
        if(returned.pathname!=="/payment-return")throw Error();
        let message="The seller will verify your payment independently. Keep your checkout receipt and contact the seller if you need help.";
        if(returned.searchParams.has("cancel_token")){
          try{
            const outcome=await cancelCustomerCheckout(returned.searchParams.get("reference")??"",returned.searchParams.get("cancel_token")??"");
            message=outcome.cancelled?"Your unpaid checkout was cancelled.":"Payment status could not confirm cancellation. The seller will verify the order.";
          }catch{message="Payment status could not confirm cancellation. The seller will verify the order.";}
        }
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
          "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
          "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"});
        res.end("<!doctype html><html lang='en'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Payment return</title><main><h1>Payment return</h1><p>"+message+"</p></main></html>");
        return;
      }
      if(req.method==="GET" && req.url==="/download"){
        res.setHeader("X-Robots-Tag","noindex, nofollow");
        const nonce=randomBytes(20).toString("base64");
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
          "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
          "Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
        res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>Collect your file · Mako</title><style nonce="${nonce}">
          :root{color-scheme:light dark;font:17px system-ui}main{max-width:30rem;margin:15vh auto;padding:2rem}
          h1{letter-spacing:-.04em}button{font:inherit;padding:.7rem 1.3rem;border-radius:2rem;background:CanvasText;color:Canvas;border:none;cursor:pointer}</style>
          <main><h1>Your order</h1><p role="status">Your file is available after payment verification and processing.</p><section id="stages"></section><button id="download">Download file</button></main>
          <script nonce="${nonce}">
          const token=location.hash.slice(1),button=document.querySelector('#download'),statusLine=document.querySelector('p');
          const post=(path,data)=>fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...data})});
          async function collect(ordinal){const r=await post('/download',{ordinal});if(!r.ok)throw Error();
            const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());
            a.download=r.headers.get('Content-Disposition').split('"')[1];a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);}
          (async()=>{try{
            const r=await post('/order-status',{});if(!r.ok){location.replace('/order#'+token);return;}
            const data=await r.json();button.hidden=true;
            const money=n=>data.currency+' $'+(n/100).toFixed(2);
            statusLine.textContent='Total '+money(data.totalCents)+' · Outstanding '+money(data.outstandingCents);
            for(const s of data.stages){
              const section=document.createElement('article'),title=document.createElement('h2'),state=document.createElement('p');
              title.textContent=(s.ordinal+1)+'. '+s.label;
              state.textContent=money(s.amountCents)+' · Outstanding '+money(s.outstandingCents)+' · '+(s.paid?'Settled':'Payment outstanding')+' · '+(s.released?'Released':s.eligible?'Available':'Locked')+' · '+s.filename+(s.correctionPending?' · Correction under review':'');
              const get=document.createElement('button');get.textContent='Download stage';get.disabled=!s.eligible;
              get.onclick=async()=>{try{await collect(s.ordinal);statusLine.textContent='Download started.';}catch{statusLine.textContent='Stage unavailable.';}};
              section.append(title,state,get);
              if(s.released && s.eligible){const input=document.createElement('textarea'),ask=document.createElement('button');
                input.setAttribute('aria-label','Describe correction');ask.textContent='Request correction';
                ask.onclick=async()=>{try{const result=await post('/correction',{ordinal:s.ordinal,evidence:input.value});if(!result.ok)throw Error();
                  statusLine.textContent='Correction requested.';}catch{statusLine.textContent='Check the correction request.';}};
                section.append(input,ask);}
              document.querySelector('#stages').append(section);
            }
          }catch{}})();
          button.onclick=async()=>{button.disabled=true;try{
            const r=await fetch('/download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
            if(!r.ok)throw Error();
            const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());
            a.download=r.headers.get('Content-Disposition').split('"')[1];a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
            statusLine.textContent='Download started.';
          }catch{statusLine.textContent='File unavailable. Check your original link or contact the seller.'}finally{button.disabled=false}};
          </script></html>`);
        return;
      }
      if(await buyerPortalRequest(req,res,origin))return;
      if(req.method==="POST" && req.headers.origin===origin && (req.url==="/order-status" || req.url==="/correction")){
        const b=await readJsonBody(req,2048) as {token:string;ordinal:number;evidence:string};
        const result=req.url==="/order-status"?buyerMilestoneStatus(b.token):
          (requestMilestoneCorrection(b.token,b.ordinal,b.evidence),{ok:true});
        res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify(result));return;
      }
      if(req.method==="POST" && req.url==="/download" && req.headers.origin===origin){
        const {token,ordinal}=await readJsonBody(req,256) as {token:string;ordinal?:number};
        const transfer=ordinal===undefined?downloadBuyerOrder(token):downloadServiceOrder(token,ordinal);

        res.once("finish",()=>{
          if(res.statusCode!==200)return;
          try{transfer.complete();}
          catch{console.warn("Could not confirm service transmission.");}
        });
        return sendArtifact(res,transfer.file);
      }
    }catch{ /* Never reveal which token, order or payment check failed. */ }
    res.writeHead(404,{"Cache-Control":"no-store"});res.end("Unavailable");
  });
}

let activeOrigin:string|null=null;
export const runningDeliveryOrigin=()=>activeOrigin;
export function startDeliveryServer(server:import("node:http").Server, testPort?:number){
  const origin=deliveryOrigin();
  const port=testPort ?? Number(process.env.ARCHIPELAGO_DELIVERY_PORT);
  if(!origin || !Number.isInteger(port) || (port<1024 && !(testPort===0)) || port>65535 ||
    process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN || process.env.ARCHIPELAGO_FIXTURE_URL)return;
  const gateway=createDeliveryServer(origin);
  gateway.on("error",()=>console.warn("Buyer download listener unavailable."));
  server.once("listening",()=>gateway.listen(port,"127.0.0.1",()=>{activeOrigin=origin;}));
  server.once("close",()=>{activeOrigin=null;gateway.close();});
  return gateway;
}
