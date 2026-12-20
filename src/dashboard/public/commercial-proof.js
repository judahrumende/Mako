import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure} from "./workspace-library.js";
import {observationTime,evidenceActions,evidenceSubmission} from "./evidence-form.js";

const note=text=>el("p","ws-meta",text);
const usd=n=>n==null?"Unknown":"US$"+(n/100).toLocaleString("en-US",{minimumFractionDigits:2});
const aud=n=>n==null?"Unknown":"A$"+(n/100).toLocaleString("en-AU",{minimumFractionDigits:2});
const date=n=>n==null?"Unconfirmed":new Date(n).toLocaleString();
const count=n=>n==null?"Unknown":String(n);
const api="/api/commercial-proof/";

function cohortView(c){
  return stack(note("Business · "+c.businessId+" · Trial · "+(c.trialId??"Unbound")),
    note("Source · "+(c.source||"Unknown")+" · Since · "+date(c.since)),
    note("Evidence · "+c.evidenceStrength),
    ...c.stages.map(s=>note(s.name+" · "+count(s.count))),
    note("Conversion · "+(c.conversion?c.conversion.paid+" paid / "+c.conversion.exposed+" exposed":"Unknown")),
    note("Effort · "+count(c.effort.minutes)+" min · Owner · "+count(c.effort.ownerMinutes)+" min · Elapsed · "+count(c.effort.elapsedMinutes)+" min"),
    note("Attributable costs · "+aud(c.costs.attributableCents)+" · Net receipts · "+aud(c.receipts.netCents)),
    note("Bottleneck · "+c.bottleneck.stage+" · "+c.bottleneck.reason),
    note("Next test · "+c.bottleneck.nextTest));
}

function planningEntry(c,onSaved,activity){
  if(!c.planningScope)return note("A bound cohort and deadline are required to record planning evidence.");
  const panel=disclosure("Record planning evidence");
  const body=panel.lastElementChild;
  let built=false;
  panel.addEventListener("toggle",()=>{
    if(!panel.open || built)return;
    built=true;
    const form=el("form","ws-stack-small"),message=note("");
    message.setAttribute("role","status");
    const fields={};
    for(const [key,label] of [["reachableBuyers","Distinct permitted buyers reachable before deadline"],
      ["deliverySlots","Additional delivery slots before deadline"],["settlementDelayMs","Settlement delay in milliseconds"]]){
      const prior=c.scenario.evidence[key];
      const value=document.createElement("input"),source=document.createElement("input"),at=document.createElement("input");
      value.type="number";value.min="0";value.step="1";
      value.max=key==="settlementDelayMs"?String(Number.MAX_SAFE_INTEGER):"1000000000";
      value.value=prior?String(prior.value):"";
      source.type="text";source.maxLength=1000;source.value=prior?.source??"";
      const readTime=observationTime(at,prior?.observedAt);
      fields[key]={value,source,at,readTime};
      form.append(el("fieldset","ws-stack-small",el("legend","",label),
        el("label","ar-stack","Value",value),el("label","ar-stack","Evidence reference",source),
        el("label","ar-stack","Observed at",at)));
    }
    const actions=evidenceActions(form,"Record planning evidence","I checked these values for this cohort and deadline.");
    form.append(message);
    evidenceSubmission(form,{...actions,message,save:()=>{
      const evidence=Object.fromEntries(Object.entries(fields).map(([key,f])=>{
        if(!f.value.value && !f.source.value.trim() && !f.at.value)return [key,null];
        if(!f.value.value || !f.source.value.trim() || !f.at.value)throw Error("Complete each evidence value, reference and date, or clear all three.");
        return [key,{value:Number(f.value.value),source:f.source.value.trim(),observedAt:f.readTime()}];
      }));
      return activity.track(()=>get(api+"feasibility",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({scope:c.planningScope,evidence,confirmed:actions.confirmation.checked})}));
    },onSaved});
    body.append(note("Enter current references for this cohort and deadline. Clear all fields for an unknown value. This grants no authority to contact, spend or commit delivery."),form);
  });
  return panel;
}

function scenarioView(c,onSaved,activity){
  const s=c.scenario;
  const evidence=Object.entries(s.evidence).map(([key,e])=>
    note(key+" · "+(e?JSON.stringify(e.value)+" · "+e.source+" · "+date(e.observedAt):c.evidenceStates?.[key]??"Unconfirmed")));
  return stack(note("Settled revenue · "+usd(s.settledCents)+" · Gap · "+usd(s.gapCents)),
    note("Required orders · "+count(s.requiredOrders)),
    note("Conditional scenario · "+usd(s.ceilingCents)+" · Orders · "+count(s.scenarioOrders)),
    note("Shortfall · "+usd(s.shortfallCents)+" · Limiting factor · "+s.limitingFactor),
    note("Unconditional future revenue · "+usd(s.unconditionalFutureCents)),
    note("Missing evidence · "+(s.missing.join(", ")||"None")),
    note("Next test · "+s.nextTest),...s.assumptions.map(note),disclosure("Scenario evidence",...evidence),planningEntry(c,onSaved,activity));
}

function cohortPanel(kind,c,activity){
  const titleFor=row=>row.businessId+" · "+(row.source||"Unknown source")+" · Trial "+(row.trialId??"Unbound")+
    (row.scenario?" · Scenario "+usd(row.scenario.ceilingCents):row.evidenceStrength?" · "+row.evidenceStrength:"");
  const title=titleFor(c);
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  const panel=disclosure(title,content,message);
  const params=new URLSearchParams({detail:"1",businessId:c.businessId});
  if(c.trialId!=null)params.set("trialId",String(c.trialId));
  if(c.source!=null)params.set("source",c.source);
  if(c.deadline!=null)params.set("deadline",String(c.deadline));
  let loaded=false,loading=false,retry=null,recorded=false;
  async function load(saved=false){
    if(loading)return;
    if(saved)recorded=true;
    loading=true;
    message.textContent="Loading…";
    try{
      const data=await get(api+kind+"?"+params);
      if(data.availability!=="available")throw Error("Scoped evidence unavailable.");
      const focused=document.activeElement;
      const restoreFocus=(retry && focused===retry) || (recorded && content.contains(focused));
      if(!data.cohort){
        content.replaceChildren(note("This cohort is no longer available."));
      }else{
        panel.firstElementChild.textContent=titleFor(data.cohort);
        const onSaved=()=>activity.track(()=>load(true));
        content.replaceChildren(kind==="funnel"?cohortView(data.cohort):scenarioView(data.cohort,onSaved,activity));
      }
      if(restoreFocus)panel.firstElementChild.focus();
      retry=null;
      loaded=true;
      message.textContent=recorded?"Evidence recorded. This cohort has been refreshed.":"";
      recorded=false;
    }catch(error){
      loaded=false;
      message.textContent=recorded?"Evidence recorded. Refresh this cohort to see the latest result.":error.message||"Scoped evidence unavailable.";
      if(!retry){
        const restoreFocus=recorded && content.contains(document.activeElement);
        retry=button("Try again",()=>load());
        content.replaceChildren(retry);
        if(restoreFocus)retry.focus();
      }
    }finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}

function readPanel(title,kind){
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  const panel=disclosure(title,content,message);
  let loaded=false,loading=false,offset=0,retry=null,revision=0,pending=0;
  const activity={
    async track(action){
      revision++;pending++;
      try{return await action();}finally{pending--;revision++;}
    }
  };
  content.addEventListener("input",()=>revision++);
  content.addEventListener("change",()=>revision++);
  const editing=()=>!!content.querySelector("form") &&
    [...content.querySelectorAll("form")].some(form=>form.closest("details")?.open);
  const atRisk=()=>pending>0 || editing() ||
    (content.contains(document.activeElement) && document.activeElement!==retry);
  const defer=()=>{
    message.textContent="The current view was kept. Finish or close planning forms and move focus to the page controls, then refresh or change page.";
  };
  const previous=button("Previous",()=>load(Math.max(0,offset-20)));
  const next=button("Next",()=>load(offset+20));
  const refresh=button("Refresh",()=>load(offset));
  const pages=el("div","ws-actions",previous,next,refresh);
  panel.append(pages);
  async function load(start=0){
    if(loading)return;
    if(loaded && atRisk()){defer();return;}
    const requestedRevision=revision;
    loading=true;message.textContent="Loading…";
    try{
      const data=await get(api+kind+"?offset="+start);
      if(data.availability!=="available")throw Error(kind==="funnel"?"Funnel evidence unavailable.":"Feasibility evidence unavailable.");
      // A response can arrive after a form was opened, edited or saved, or
      // after focus moved into the content. Its snapshot may now be stale.
      if(loaded && (revision!==requestedRevision || atRisk())){defer();return;}
      offset=start;loaded=true;
      const headings=kind==="feasibility"?[
        note("Target · "+usd(data.targetCents)+" · Deadline · "+date(data.deadline)),
        note("Each cohort is a separate conditional scenario. Future purchases are not guaranteed.")
      ]:[];
      const focused=document.activeElement;
      content.replaceChildren(...headings,...data.cohorts.map(c=>cohortPanel(kind,{...c,deadline:data.deadline},activity)),
        ...(!data.total?[note(kind==="funnel"?"No recorded acquisition cohorts.":"No acquisition cohorts available for a scenario.")]:[]));
      previous.disabled=offset===0;next.disabled=offset+data.cohorts.length>=data.total;
      if(retry && focused===retry)refresh.focus();
      retry=null;
      if(focused===previous && previous.disabled)(next.disabled?refresh:next).focus();
      if(focused===next && next.disabled)(previous.disabled?refresh:previous).focus();
      message.textContent=data.total?(offset+1)+"–"+(offset+data.cohorts.length)+" of "+data.total:"";
    }catch(error){
      message.textContent=error.message||"Records unavailable.";
      if(!loaded && !retry){
        retry=button("Try again",()=>load(start));
        content.replaceChildren(retry);
      }
    }finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}

export function commercialProofPanels(){
  return [readPanel("Acquisition funnel","funnel"),readPanel("Revenue feasibility","feasibility")];
}
