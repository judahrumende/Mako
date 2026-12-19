import {randomBytes} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import {authoriseSubscription,cancelSubscription,downloadSubscription,inspectSubscription,refreshSubscription} from "../commerce/subscriptions.js";
import {readJsonBody} from "./dashboard-http.js";

// Mounted exclusively on the buyer listener. Tokens remain in the URL fragment.
export async function subscriptionBuyer(req:IncomingMessage,res:ServerResponse,origin:string){
  if(req.url!=="/subscription")return false;
  const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
    "X-Robots-Tag":"noindex, nofollow"};
  try{
    if(req.method==="GET"){
      const nonce=randomBytes(20).toString("base64");
      res.writeHead(200,{...headers,"Content-Type":"text/html; charset=utf-8",
        "Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
      res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Subscription terms</title><style nonce="${nonce}">
      :root{color-scheme:light dark;font:16px system-ui}body{margin:0}main{max-width:36rem;margin:8vh auto;padding:1.5rem}
      h1{letter-spacing:-.04em}button,a{font:inherit}button{padding:.7rem 1.1rem;border:1px solid GrayText;border-radius:1rem;cursor:pointer}
      pre{white-space:pre-wrap;overflow-wrap:anywhere}li{margin:.8rem 0}label{display:block;margin:1rem 0}
      </style><main><h1>Your subscription</h1><section id="terms"></section><p id="status" role="status"></p>
      <label><input id="consent" type="checkbox"> I authorise the displayed monthly charges until I cancel.</label>
      <button id="start">Authorise and continue to checkout</button>
      <p><a id="checkout" hidden>Continue to hosted checkout</a></p>
      <label><input id="stopConsent" type="checkbox"> Stop future renewals.</label>
      <button id="stop">Cancel renewals</button> <button id="refresh">Check payments</button>
      <h2>Period receipts</h2><ul id="periods"></ul></main>
      <script nonce="${nonce}">
      const token=location.hash.slice(1),by=id=>document.getElementById(id),statusLine=by('status');
      async function call(action,extra={}){
        const r=await fetch('/subscription',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,action,...extra})});
        if(!r.ok)throw Error('Request unavailable. Check the link or try again.');return r.json();
      }
      function render(t){
        const el=by('terms');el.replaceChildren();
        for(const text of [t.business+' · '+t.seller,'AUD $'+(t.amountCents/100).toFixed(2)+' every '+t.interval,
          t.scope,'Buyer · '+t.buyer,'Status · '+t.status,'Provider · '+(t.mode|| (t.available?'configured':'unavailable'))]){
          const p=document.createElement('p');p.textContent=text;el.append(p);
        }
        const details=document.createElement('details'),summary=document.createElement('summary'),input=document.createElement('pre');
        summary.textContent='Authorised input';input.textContent=t.input;details.append(summary,input);el.append(details);
        const a=by('checkout');a.hidden=!t.checkoutUrl;if(t.checkoutUrl)a.href=t.checkoutUrl;
        by('start').disabled=!t.available || t.status==='cancelled' || t.status==='cancellation pending';
        by('stop').disabled=!['authorised','cancellation pending'].includes(t.status);
        by('periods').replaceChildren(...t.periods.map(p=>{
          const li=document.createElement('li');li.textContent=p.invoiceId+' · '+new Date(p.start).toLocaleDateString()+' – '+new Date(p.end).toLocaleDateString()+' · '+p.state;
          if(p.refundedCents)li.append(' · Refunded AUD $'+(p.refundedCents/100).toFixed(2));
          if(p.eligible){const b=document.createElement('button');b.textContent='Download this period';b.onclick=()=>download(p.invoiceId);li.append(' ',b);}return li;
        }));
      }
      async function run(action,extra){try{statusLine.textContent='Checking…';render(await call(action,extra));statusLine.textContent='Updated.';}
        catch(e){statusLine.textContent=e.message;}}
      async function download(invoiceId){try{const f=await call('download',{invoiceId});const a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob([f.content],{type:f.mime}));a.download=f.filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }catch(e){statusLine.textContent=e.message;}}
      by('start').onclick=()=>run('authorise',{approved:by('consent').checked});
      by('stop').onclick=()=>run('cancel',{approved:by('stopConsent').checked});
      by('refresh').onclick=()=>run('refresh');void run('inspect');
      </script></html>`);
      return true;
    }
    if(req.method!=="POST" || req.headers.origin!==origin)throw Error();
    const b=await readJsonBody(req,2048) as {token:string;action:string;approved:boolean;invoiceId:string};
    let result;
    switch(b.action){
      case "inspect":result=inspectSubscription(b.token);break;
      case "authorise":result=await authoriseSubscription(b.token,b.approved);break;
      case "cancel":result=await cancelSubscription(b.token,b.approved);break;
      case "refresh":result=await refreshSubscription(b.token);break;
      case "download":result=await downloadSubscription(b.token,b.invoiceId);break;
      default:throw Error();
    }
    res.writeHead(200,{...headers,"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(result));
  }catch{
    res.writeHead(409,{...headers,"Content-Type":"application/json; charset=utf-8"});
    res.end(JSON.stringify({error:"Subscription action unavailable. Check authority and provider evidence."}));
  }
  return true;
}
