import {subscriptionBuyer} from "./subscription-buyer.js";
import { commercialEnabled } from "../commerce/commercial-mandate.js";
import { buyerDocument, buyerDocumentPath } from "../commerce/public-offer.js";
import { businessSalesStatus } from "../integrations/business-sales.js";
import { mailStatus } from "../sales-mail.js";
import { createServer, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readJsonBody } from "./dashboard-http.js";
import { downloadServiceOrder } from "../commerce/service-orders.js";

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
      // Explicit publication only. Never expose a newly connected address
      // or silently substitute an audit when digital work is unavailable.
      if(req.method==="GET" && req.url && buyerDocumentPath.test(req.url)){
        const address=process.env.ARCHIPELAGO_PUBLIC_SALES_EMAIL;
        if(!address || !commercialEnabled())throw Error();
        const tools=businessSalesStatus();
        const inbox=tools.connected ? (tools.mailboxActive ? tools.email : null) : mailStatus().email;
        if(!inbox || inbox!==address)throw Error();
        const page=buyerDocument(address,origin,req.url);
        res.writeHead(200,{"Content-Type":page.mime+"; charset=utf-8","Cache-Control":"no-store",
          "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"});
        res.end(page.body);
        return;
      }
      if(req.method==="GET" && req.url==="/payment-return"){
        res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
          "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
          "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"});
        res.end("<!doctype html><html lang='en'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Payment return</title><main><h1>Payment return</h1><p>The seller will verify your payment independently. Keep your checkout receipt and contact the seller if you need help.</p></main></html>");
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
          <main><h1>Your order</h1><p role="status">Your file is available after payment verification and processing.</p><button>Download file</button></main>
          <script nonce="${nonce}">
          const token=location.hash.slice(1),button=document.querySelector('button'),statusLine=document.querySelector('p');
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
      if(req.method==="POST" && req.url==="/download" && req.headers.origin===origin){
        const {token}=await readJsonBody(req,256) as {token:string};
        const transfer=downloadServiceOrder(token);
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
export function startDeliveryServer(server:import("node:http").Server){
  const origin=deliveryOrigin();
  const port=Number(process.env.ARCHIPELAGO_DELIVERY_PORT);
  if(!origin || !Number.isInteger(port) || port<1024 || port>65535 ||
    process.env.ARCHIPELAGO_PORTFOLIO_ORIGIN || process.env.ARCHIPELAGO_FIXTURE_URL)return;
  const gateway=createDeliveryServer(origin);
  gateway.on("error",()=>console.warn("Buyer download listener unavailable."));
  server.once("listening",()=>gateway.listen(port,"127.0.0.1",()=>{activeOrigin=origin;}));
  server.once("close",()=>{activeOrigin=null;gateway.close();});
}
