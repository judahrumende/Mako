import {buyerLanguageSelector,buyerLanguageScript} from "./buyer-ui-copy.js";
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
  :root{color-scheme:light dark;font:16px system-ui}body{margin:0}
  main{width:100%;max-width:38rem;box-sizing:border-box;margin:clamp(1rem,8vh,4rem) auto;padding:1rem}
  h1{letter-spacing:-.04em;min-width:0;max-width:100%;overflow-wrap:anywhere}
  h2,p,label{min-width:0;max-width:100%;overflow-wrap:anywhere}
  .buyer-language-choice{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;min-width:0}
  .buyer-language-choice select{box-sizing:border-box;min-width:0;width:min(100%,18rem)}
  dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.7fr);gap:.7rem}
  dt,dd{min-width:0}dd{margin:0;overflow-wrap:anywhere;word-break:break-word}
  button,textarea,select{font:inherit}button,select{box-sizing:border-box;min-height:44px;max-width:100%;padding:.65rem 1rem;border-radius:2rem;cursor:pointer}
  button:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid Highlight;outline-offset:3px}
  textarea{display:block;box-sizing:border-box;width:100%;max-width:100%;min-width:0;min-height:5rem;margin:1rem 0}
  section{margin:1.5rem 0}#standard:not([hidden]){display:flex;flex-wrap:wrap;gap:.5rem}
  @media(max-width:40rem){dl{grid-template-columns:minmax(0,1fr);gap:.3rem}dd{margin-block-end:.5rem}}
  @media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
  </style><main>${buyerLanguageSelector}<h1 data-copy="title">Your order</h1><p id="service"></p><dl id="details"></dl>
  <section id="standard"><button id="download" data-copy="download" disabled>Download file</button> <button id="accept" data-copy="accept" disabled>Accept delivery</button></section>
  <section id="standard-correction"><h2 data-copy="correction">Request a correction</h2><form id="form"><label for="message" data-copy="defect">Describe the defect in the agreed deliverable</label>
  <textarea id="message" maxlength="2000" required></textarea><button data-copy="submit">Submit request</button></form></section>
  <section id="milestones" hidden></section><p role="status" id="notice"></p></main><script nonce="${nonce}">
  ${buyerLanguageScript}
  const token=location.hash.slice(1),notice=document.querySelector('#notice'),download=document.querySelector('#download'),
    accept=document.querySelector('#accept'),form=document.querySelector('#form');let state,key,noticeKey,stages;
  const stageDrafts=new Map();
  function tell(k){noticeKey=k;notice.textContent=t()[k];}
  function redraw(){
    if(noticeKey)notice.textContent=t()[noticeKey];
    if(!state)return;
    document.querySelector('#service').textContent=state.service;
    document.querySelector('#standard').hidden=!!state.hasMilestones;
    document.querySelector('#standard-correction').hidden=!!state.hasMilestones;
    const milestoneArea=document.querySelector('#milestones');
    milestoneArea.hidden=!state.hasMilestones;
    if(state.hasMilestones && stages){
      milestoneArea.replaceChildren();
      const money=n=>new Intl.NumberFormat(language,{style:'currency',currency:stages.currency,currencyDisplay:'code'}).format(n/100);
      const summary=document.createElement('p');
      summary.textContent=t().total+' '+money(stages.totalCents)+' · '+t().outstanding+' '+money(stages.outstandingCents);
      milestoneArea.append(summary);
      for(const s of stages.stages){
        const article=document.createElement('article'),title=document.createElement('h2'),info=document.createElement('p');
        title.textContent=(s.ordinal+1)+'. '+s.label;
        info.textContent=money(s.amountCents)+' · '+t().outstanding+' '+money(s.outstandingCents)+' · '+
          translateStatus(s.paid?'settled':'outstanding')+' · '+translateStatus(s.released?'released':s.eligible?'available':'locked')+
          ' · '+s.filename+(s.correctionPending?' · '+translateStatus('review'):'');
        const get=document.createElement('button');get.textContent=t().stage;get.disabled=!s.eligible;
        get.onclick=async()=>{try{
          const r=await call('/download',{ordinal:s.ordinal}),a=document.createElement('a');
          a.href=URL.createObjectURL(await r.blob());a.download=r.headers.get('Content-Disposition').split('"')[1];a.click();
          setTimeout(()=>URL.revokeObjectURL(a.href),30000);tell('downloaded');await refresh();
        }catch{tell('unavailable');}};
        article.append(title,info,get);
        if(s.released && s.eligible){
          const label=document.createElement('label'),input=document.createElement('textarea'),ask=document.createElement('button');
          label.textContent=t().describe;label.append(input);input.maxLength=1000;input.value=stageDrafts.get(s.ordinal)??'';
          input.oninput=()=>stageDrafts.set(s.ordinal,input.value);
          ask.textContent=t().request;ask.disabled=s.correctionPending;
          ask.onclick=async()=>{try{
            await call('/correction',{ordinal:s.ordinal,evidence:input.value});stageDrafts.delete(s.ordinal);
            tell('requested');await refresh();
          }catch{tell('check');}};
          article.append(label,ask);
        }
        milestoneArea.append(article);
      }
    }
    const details=document.querySelector('#details');details.replaceChildren();
    for(const [label,value] of [['payment',state.payment],['processing',state.processing],['availability',state.availability],
      ['correctionLabel',state.correction],['acceptance',state.acceptance],['support',state.support]]){
      const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=t()[label];dd.textContent=translateStatus(value);details.append(dt,dd);}
    if(state.generation){
      const deadline=state.generation.deadline;
      const deadlineValue=deadline?[
        deadline.deliveryBy||'',deadline.turnaroundHours?t().turnaround+' '+deadline.turnaroundHours+' '+t().afterPaymentAndInput:''
      ].filter(Boolean).join(' · '):t().noAgreedDeadline;
      const required=state.generation.requiredOutput?.requiredFields?.join(', ')||t().notVerified;
      const rows=[[t().serviceJob,state.generation.jobId+' · '+t().attempt+' '+state.generation.attempt+' · '+translateStatus(state.generation.state)],
        [t().objective,state.generation.objective.serviceId+' · '+state.generation.objective.scope],
        [t().contractHash,state.generation.contractHash||t().notVerified],
        [t().inputHash,state.generation.acceptedInputHash||t().notVerified],
        [t().requiredOutput,required],
        [t().deliveryDeadline,deadlineValue],
        [t().artifactCheck,state.generation.artifactChecksum?t().verifiedArtifact+' '+state.generation.artifactChecksum:t().notVerified]];
      for(const [label,value] of rows){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;details.append(dt,dd);}
    }
    download.disabled=state.availability!=='available';accept.disabled=download.disabled||state.acceptance==='accepted';
    form.querySelector('button').disabled=download.disabled||state.support==='open';
  }
  async function call(path,extra={}){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({token,...extra})});if(!r.ok)throw Error();return r;}
  async function refresh(){
    state=await (await call('/order/status')).json();
    if(state.hasMilestones)stages=await (await call('/order-status')).json();
    redraw();
  }
  function fail(){tell('failed');}
  download.onclick=async()=>{download.disabled=true;try{const r=await call('/download');const a=document.createElement('a');
    a.href=URL.createObjectURL(await r.blob());a.download=r.headers.get('Content-Disposition').split('"')[1];a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);tell('downloaded');await refresh();}catch{fail();download.disabled=false;}};
  accept.onclick=async()=>{try{await call('/order/accept',{version:state.version});tell('accepted');await refresh();}catch{fail();}};
  form.onsubmit=async e=>{e.preventDefault();try{key??=crypto.randomUUID();await call('/order/correction',
    {key,message:document.querySelector('#message').value});key=undefined;form.reset();tell('received');await refresh();}catch{fail();}};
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
