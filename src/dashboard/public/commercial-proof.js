import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
const usd=n=>n==null?"Unknown":"US$"+(n/100).toLocaleString("en-US",{minimumFractionDigits:2});
const aud=n=>n==null?"Unknown":"A$"+(n/100).toLocaleString("en-AU",{minimumFractionDigits:2});
const date=n=>n==null?"Unconfirmed":new Date(n).toLocaleString();
const count=n=>n==null?"Unknown":String(n);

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

function readPanel(title,path,render){
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  let loaded=false,loading=false;
  const panel=disclosure(title,content,message);
  async function load(){
    if(loading)return;
    loading=true;message.textContent="Loading…";
    try{
      const data=await get(path);
      content.replaceChildren(...render(data),button("Refresh",load));
      message.textContent="";loaded=true;
    }catch(error){message.textContent=error.message||"Records unavailable.";content.replaceChildren(button("Try again",load));}
    finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}

function planningEntry(c){
  if(!c.planningScope)return note("A bound cohort and deadline are required to record planning evidence.");
  const form=el("form","ws-stack-small"),message=note("");
  message.setAttribute("role","status");
  const fields={};
  const local=at=>at?new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,23):"";
  for(const [key,label] of [["reachableBuyers","Distinct permitted buyers reachable before deadline"],
    ["deliverySlots","Additional delivery slots before deadline"],["settlementDelayMs","Settlement delay in milliseconds"]]){
    const prior=c.scenario.evidence[key];
    const value=document.createElement("input"),source=document.createElement("input"),at=document.createElement("input");
    value.type="number";value.min="0";value.step="1";
    value.max=key==="settlementDelayMs"?String(Number.MAX_SAFE_INTEGER):"1000000000";
    value.value=prior?String(prior.value):"";
    source.type="text";source.maxLength=1000;source.value=prior?.source??"";
    at.type="datetime-local";at.step="0.001";at.value=local(prior?.observedAt);
    fields[key]={value,source,at};
    form.append(el("fieldset","ws-stack-small",el("legend","",label),
      el("label","ar-stack","Value",value),el("label","ar-stack","Evidence reference",source),
      el("label","ar-stack","Observed at",at)));
  }
  const confirm=document.createElement("input");confirm.type="checkbox";confirm.required=true;
  const submit=document.createElement("button");submit.type="submit";submit.className="button button-quiet";submit.textContent="Record planning evidence";
  form.append(el("label","",confirm," I checked these values for this cohort and deadline."),submit,message);
  form.addEventListener("input",e=>{if(e.target!==confirm)confirm.checked=false;});
  form.addEventListener("submit",async e=>{
    e.preventDefault();submit.disabled=true;
    try{
      const evidence=Object.fromEntries(Object.entries(fields).map(([key,f])=>{
        if(!f.value.value && !f.source.value.trim() && !f.at.value)return [key,null];
        if(!f.value.value || !f.source.value.trim() || !f.at.value)throw Error("Complete each evidence value, reference and date, or clear all three.");
        return [key,{value:Number(f.value.value),source:f.source.value.trim(),observedAt:new Date(f.at.value).getTime()}];
      }));
      const result=await get("/api/commercial-proof/feasibility",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({scope:c.planningScope,evidence,confirmed:confirm.checked})});
      const row=result.cohorts.find(x=>x.businessId===c.businessId && x.trialId===c.trialId && x.source===c.source);
      message.textContent="Evidence recorded. Conditional scenario · "+usd(row?.scenario.ceilingCents)+". Refresh the panel to see the updated scenario.";
      confirm.checked=false;
    }catch(error){message.textContent=error.message||"Evidence could not be recorded.";}
    finally{submit.disabled=false;}
  });
  return disclosure("Record planning evidence",note("Enter current references for this cohort and deadline. Clear all fields for an unknown value. This grants no authority to contact, spend or commit delivery."),form);
}

export function commercialProofPanels(){
  const funnel=readPanel("Acquisition funnel","/api/commercial-proof/funnel",data=>{
    if(data.availability!=="available")return [note("Funnel evidence unavailable.")];
    if(!data.cohorts.length)return [note("No recorded acquisition cohorts.")];
    return data.cohorts.map(c=>{
      const content=stack(cohortView(c)),message=note("");
      message.setAttribute("role","status");
      const panel=disclosure(c.businessId+" · "+(c.source||"Unknown source")+" · Trial "+(c.trialId??"Unbound"),content,message);
      let loading=false;
      panel.addEventListener("toggle",async()=>{
        if(!panel.open||loading)return;
        loading=true;
        try{
          const fresh=await get("/api/commercial-proof/funnel?businessId="+encodeURIComponent(c.businessId));
          const row=fresh.cohorts.find(r=>r.trialId===c.trialId && r.source===c.source);
          content.replaceChildren(row?cohortView(row):note("This cohort is no longer available."));
          message.textContent="";
        }catch(error){message.textContent=error.message||"Scoped evidence unavailable.";}
        finally{loading=false;}
      });
      return panel;
    });
  });
  const feasibility=readPanel("Revenue feasibility","/api/commercial-proof/feasibility",data=>{
    if(data.availability!=="available")return [note("Feasibility evidence unavailable.")];
    const heading=note("Target · "+usd(data.targetCents)+" · Deadline · "+date(data.deadline));
    if(!data.cohorts.length)return [heading,note("No acquisition cohorts available for a scenario.")];
    return [heading,note("Each cohort is a separate conditional scenario. Future purchases are not guaranteed."),
      ...data.cohorts.map(c=>{
        const s=c.scenario;
        const evidence=Object.entries(s.evidence).map(([key,e])=>
          note(key+" · "+(e?JSON.stringify(e.value)+" · "+e.source+" · "+date(e.observedAt):"Unconfirmed")));
        return disclosure(c.businessId+" · "+(c.source||"Unknown source"),
          note("Settled revenue · "+usd(s.settledCents)+" · Gap · "+usd(s.gapCents)),
          note("Required orders · "+count(s.requiredOrders)),
          note("Conditional scenario · "+usd(s.ceilingCents)+" · Orders · "+count(s.scenarioOrders)),
          note("Shortfall · "+usd(s.shortfallCents)+" · Limiting factor · "+s.limitingFactor),
          note("Unconditional future revenue · "+usd(s.unconditionalFutureCents)),
          note("Missing evidence · "+(s.missing.join(", ")||"None")),
          note("Next test · "+s.nextTest),...s.assumptions.map(note),disclosure("Scenario evidence",...evidence),planningEntry(c));
      })];
  });
  return [funnel,feasibility];
}
