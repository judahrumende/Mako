import { onBusinessChange, selectedBusiness } from "./workspace-live-business.js";
import { el, get, link, recordedTime } from "./workspace-ui.js";

const status=document.getElementById("opportunity-decision-status");
const list=document.getElementById("opportunity-decision-list");
const details=document.getElementById("opportunity-decision-details");
const older=document.getElementById("opportunity-decision-older");
const pageSize=10;
const stamp=new Intl.DateTimeFormat(undefined,{day:"numeric",month:"short",hour:"numeric",minute:"numeric"});
let snapshot;
let failed=false;
let pending=false;
let cursor;
let selectedId;
let selectedRecord;
let pages=[];

function statusText(){
  if(!selectedBusiness())return "Select a Business to see its scoped decision receipts.";
  if(failed){
    const last=recordedTime(snapshot?.lastConfirmedAt);
    return `Opportunity decisions unavailable.${last?` Last confirmed ${last}.`:" No completed check is available."}`;
  }
  if(!snapshot)return "Checking decisions…";
  if(snapshot.status==="never_checked")return "No shadow decision check has completed yet.";
  if(snapshot.status==="failed"){
    const last=recordedTime(snapshot.lastConfirmedAt);
    return `The latest shadow check failed.${last?` Last confirmed ${last}.`:" No completed check is available."}`;
  }
  if(snapshot.status==="partial"){
    const last=recordedTime(snapshot.lastConfirmedAt);
    return `Some evidence is unavailable.${last?` Last confirmed ${last}.`:""} No capacity was reserved.`;
  }
  if(snapshot.status==="stale"){
    const last=recordedTime(snapshot.lastConfirmedAt);
    return `Decision evidence is stale.${last?` Last confirmed ${last}.`:""}`;
  }
  if(!snapshot.total)return "No completed shadow decisions for this Business.";
  return `Updated ${recordedTime(snapshot.checkedAt)} · ${snapshot.total} recorded decision${snapshot.total===1?"":"s"}.`;
}

function text(item){
  const candidate=item.evidence?.candidate;
  const state=candidate?.status==="eligible"?`Shadow rank ${candidate.rank??"pending"}`:item.disposition==="held"?"Held":"Skipped";
  const revision=item.isCurrentRevision?`Request revision ${item.requestRevision}`
    :item.currentRevision===null?`Recorded revision ${item.requestRevision} · current revision unavailable`
      :`Recorded revision ${item.requestRevision} · current revision ${item.currentRevision}`;
  return `${state} · ${revision} · ${stamp.format(item.decisionAt)} · ${item.freshness}`;
}

function renderItem(item){
  const node=el("li","opportunity-decision-item");
  const button=document.createElement("button");
  button.type="button";
  button.className="opportunity-decision-button";
  button.dataset.id=item.id;
  button.setAttribute("aria-pressed",String(item.id===selectedId));
  button.setAttribute("aria-label",text(item));
  const candidate=item.evidence?.candidate;
  const title=el("strong","",candidate?.status==="eligible"?`Eligible · shadow rank ${candidate.rank??"pending"}`:
    item.disposition==="held"?"Held":"Skipped");
  const reason=el("span","opportunity-decision-reason",item.reason);
  const meta=el("span","ws-meta",`${item.isCurrentRevision?"Current":"Superseded or unavailable"} · Request revision ${item.requestRevision} · ${recordedTime(item.decisionAt)}`);
  button.append(title,reason,meta);
  button.addEventListener("click",()=>{
    selectedId=item.id;
    selectedRecord=item;
    render();
  });
  node.append(button);
  return node;
}

function evidence(item){
  const source=item.evidence?.sourceObservation;
  const canonical=item.evidence?.canonicalRequest;
  const buyer=item.evidence?.buyerResolution;
  const restrictions=item.evidence?.restrictions;
  const radar=item.evidence?.radarFinding;
  const candidate=item.evidence?.candidate;
  const route=item.evidence?.route;
  const capacity=item.evidence?.capacity;
  const contribution=item.evidence?.contribution;
  const timing=item.evidence?.timing;
  const money=value=>Number.isSafeInteger(value)?new Intl.NumberFormat(undefined,{style:"currency",currency:"AUD"}).format(value/100):"Unavailable";
  const heading=el("h3","","Decision evidence");
  const reason=el("p","",item.reason);
  const facts=el("dl","opportunity-decision-facts");
  for(const [term,value] of [
    ["Disposition",item.disposition],
    ["Shadow eligibility",candidate?.status??"Unavailable"],
    ["Deterministic rank",candidate?.rank===null||candidate?.rank===undefined?"Not ranked":String(candidate.rank)],
    ["Decision time",recordedTime(item.decisionAt)],
    ["Freshness",item.freshness],
    ["Request revision",String(item.requestRevision)],
    ["Current revision",item.currentRevision===null?"Unavailable":String(item.currentRevision)],
    ["Canonical Buying request",canonical?.status??"Unavailable"],
    ["Buyer resolution",buyer?.status??"Unavailable"],
    ["Restrictions",restrictions?.status??"Unavailable"],
    ["Offer",item.evidence?.offer?.status??"Unavailable"],
    ["Route permission",route?.permission?.status??"Unavailable"],
    ["Route authority",route?.authority?.status??"Unavailable"],
    ["Route fit",route?.status??"Unavailable"],
    ["Same-route queue",Number.isSafeInteger(route?.queueCount)?`${route.queueCount} committed item${route.queueCount===1?"":"s"} · ${Math.round((route.queueMs??0)/60000)} min`:"Unavailable"],
    ["Route p95",Number.isSafeInteger(route?.p95Ms)?`${Math.round(route.p95Ms/60000)} min · ${route.p95Source}`:"Unavailable"],
    ["Uncommitted capacity",Number.isSafeInteger(capacity?.availableSlots)?String(capacity.availableSlots):"Unavailable"],
    ["Conservative expected net",money(contribution?.expectedNetCents)],
    ["Contribution evidence",contribution?.status??"Unavailable"],
    ["Deadline assessment",timing?.status??"Unavailable"],
    ["Safe completion estimate",Number.isSafeInteger(timing?.safeCompletionAt)?recordedTime(timing.safeCompletionAt):"Unavailable"],
    ["Recovery margin",Number.isSafeInteger(timing?.recoveryMarginMs)?`${Math.round(timing.recoveryMarginMs/1000)} sec`:"Unavailable"],
    ["Opportunity Radar",radar?.status??"Unavailable"],
  ])facts.append(el("dt","",term),el("dd","",value));
  const missing=Array.isArray(item.evidence?.missingEvidence)?item.evidence.missingEvidence:[];
  if(missing.length)facts.append(el("dt","","Missing evidence"),el("dd","",missing.join(" · ")));
  const sourceLink=source?.href?link("Open public source",source.href,"button button-quiet"):null;
  if(sourceLink){sourceLink.target="_blank";sourceLink.rel="noreferrer";sourceLink.setAttribute("aria-label","Open the public source in a new tab");}
  const requestLink=link("Open Buying requests","/jobs/sales?view=requests","button button-quiet");
  const notice=el("p","ws-meta","Read only · no capacity was reserved and no work was dispatched.");
  details.replaceChildren(heading,reason,facts,el("div","opportunity-decision-links",...[sourceLink,requestLink].filter(Boolean)),notice);
  details.hidden=false;
  details.dataset.selected=item.id;
}

function render(){
  status.textContent=statusText();
  const items=pages.flatMap(page=>page.items);
  const existing=new Map([...list.children].map(node=>[node.dataset.id,node]));
  const edge=list.getBoundingClientRect().top;
  const focused=document.activeElement.closest?.(".opportunity-decision-button")?.dataset.id;
  const anchor=list.scrollTop>0&&[...list.children].find(node=>node.dataset.id===focused&&node.getBoundingClientRect().bottom>edge);
  const top=anchor&&anchor.getBoundingClientRect().top-edge;
  const visible=new Set(items.map(item=>item.id));
  for(const [id,node] of existing)if(!visible.has(id))node.remove();
  for(const [index,item] of items.entries()){
    let node=existing.get(item.id);
    if(!node)node=renderItem(item);
    else{
      const candidate=item.evidence?.candidate;
      node.querySelector("strong").textContent=candidate?.status==="eligible"?`Eligible · shadow rank ${candidate.rank??"pending"}`:
        item.disposition==="held"?"Held":"Skipped";
      node.querySelector(".opportunity-decision-reason").textContent=item.reason;
      node.querySelector(".ws-meta").textContent=`${item.isCurrentRevision?"Current":"Superseded or unavailable"} · Request revision ${item.requestRevision} · ${recordedTime(item.decisionAt)}`;
      const button=node.querySelector("button");
      button.setAttribute("aria-pressed",String(item.id===selectedId));
      button.setAttribute("aria-label",text(item));
    }
    if(list.children[index]!==node)list.insertBefore(node,list.children[index]??null);
  }
  if(anchor?.isConnected)list.scrollTop+=anchor.getBoundingClientRect().top-list.getBoundingClientRect().top-top;
  const item=items.find(value=>value.id===selectedId);
  if(item)selectedRecord=item;
  if(selectedRecord)evidence(selectedRecord);
  else details.hidden=true;
  older.hidden=!snapshot?.hasMore||failed;
}

async function read(before){
  const businessId=selectedBusiness();
  if(!businessId||pending||document.hidden)return;
  pending=true;
  const params=new URLSearchParams({business:businessId,limit:String(pageSize)});
  if(before)params.set("before",before);
  const result=await get(`/api/live/opportunity-decisions?${params}`).catch(()=>null);
  pending=false;
  failed=!result;
  if(result){
    if(before){
      pages=[...pages,result];
    }else{
      pages=pages.length>1?[result,...pages.slice(1)]:[result];
    }
    snapshot=result;
    cursor=result.nextCursor;
  }
  render();
}

older.addEventListener("click",()=>{if(cursor)void read(cursor);});
onBusinessChange(()=>{
  pages=[];snapshot=undefined;failed=false;cursor=undefined;selectedId=undefined;selectedRecord=undefined;
  render();void read();
});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)void read();});
void read();
setInterval(()=>void read(),15_000);
