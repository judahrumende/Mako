import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure} from "./workspace-library.js";
import {observationTime,evidenceActions,evidenceSubmission} from "./evidence-form.js";

const note=text=>el("p","ws-meta",text);
const api="/api/commercial-operation/offer-decisions";
const proofApi="/api/commercial-proof/offer";

function evidenceEntry(experimentId){
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  const panel=disclosure("Experiment "+experimentId+" · Review sourced evidence",content,message);
  let loaded=false,loading=false;
  async function load(){
    if(loading)return;
    loading=true;
    try{
      const context=await get(proofApi+"?experimentId="+experimentId);
      const proof=context.reviewEvidence;
      const form=el("form","ws-stack-small");
      const inputs={};
      function input(key,label,type="text",value="",max=1000){
        const control=document.createElement("input");
        control.type=type;control.required=true;control.value=String(value??"");
        if(type==="number"){control.min="0";control.max="100000000";control.step="1";}
        else if(type==="datetime-local")control.step="0.001";
        else if(type!=="datetime-local")control.maxLength=max;
        inputs[key]=control;
        form.append(el("label","ar-stack",label,control));
      }
      input("at","When this evidence was observed","datetime-local");
      const readTime=observationTime(inputs.at,proof?.observedAt);
      input("problem","Buyer problem","text",proof?.buyerProblem);
      input("urgency","Urgency","text",proof?.urgency);
      input("workaround","Current workaround","text",proof?.workaround);
      const currency=document.createElement("select");
      currency.required=true;
      for(const code of ["AUD","USD"])currency.add(new Option(code,code));
      if(proof)currency.value=proof.price.currency;
      form.append(el("label","ar-stack","Currency for price and costs",currency));
      input("price","Buyer price in minor units","number",proof?.price.amountMinor);
      input("priceSource","Public HTTPS price source","url",proof?.price.source);
      input("cash","Cash cost in minor units","number",proof?.cost.cashMinor);
      input("minutes","Labour minutes","number",proof?.cost.labourMinutes);
      input("hourly","Hourly labour cost in minor units","number",proof?.cost.hourlyMinor);
      input("costSource","Public HTTPS cost source","url",proof?.cost.source);
      input("terms","Payment terms","text",proof?.payment.terms);
      input("paymentSource","Public HTTPS payment source","url",proof?.payment.source);
      const actions=evidenceActions(form,"Record evidence","I verified these sources and values for this observation.");
      evidenceSubmission(form,{...actions,message,save:()=>{
        const value=key=>inputs[key].value.trim();
        const number=key=>Number(value(key));
        const evidence={observationId:context.observationId,observedAt:readTime(),
          buyerProblem:value("problem"),urgency:value("urgency"),workaround:value("workaround"),
          price:{currency:currency.value,amountMinor:number("price"),source:value("priceSource")},
          cost:{currency:currency.value,cashMinor:number("cash"),labourMinutes:number("minutes"),
            hourlyMinor:number("hourly"),source:value("costSource")},
          payment:{terms:value("terms"),source:value("paymentSource")}};
        return get(proofApi,{method:"POST",mode:"cors",referrerPolicy:"same-origin",
          headers:{"Content-Type":"application/json"},body:JSON.stringify({experimentId,evidence,confirmed:actions.confirmation.checked})});
      },onSaved:()=>{
        const focused=panel.contains(document.activeElement);
        message.textContent="Evidence recorded. The next offer review will use the current observation.";
        content.replaceChildren(button("Reload evidence",()=>{loaded=false;void load();}));
        if(focused)panel.firstElementChild.focus();
      }});
      content.replaceChildren(note("Observation · "+context.observationId+" · "+new Date(context.observedAt).toLocaleString()),
        note("Buyer · "+context.buyer+" · "+(context.problem||"No description")),
        note("Original source · "+(context.source||"Unconfirmed")),
        note("Enter actual sourced values. Minor units are cents for AUD and USD. Recording evidence grants no sending or spending authority."),form);
      loaded=true;
    }catch(error){
      content.replaceChildren(note(error.message||"Current observation unavailable."),button("Try again",load));
    }finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}

export function offerValidationPanel(initial,comparison){
  const rows=stack(), message=note("");
  message.setAttribute("role","status");
  let offset=0,scope,loading=false;
  const prev=button("Previous",()=>load(Math.max(0,offset-20),scope));
  const next=button("Next",()=>load(offset+20,scope));
  const all=button("All decisions",()=>load(0,undefined));
  const observations=stack(),observationMessage=note("");
  observationMessage.setAttribute("role","status");
  let observationOffset=0,observationLoading=false,observationsLoaded=false;
  const before=button("Previous observations",()=>loadObservations(Math.max(0,observationOffset-20)));
  const after=button("Next observations",()=>loadObservations(observationOffset+20));
  const current=disclosure("Current observations",note("Review the latest observation for each open experiment."),
    observations,observationMessage,el("div","ws-actions",before,after));
  async function loadObservations(offset){
    if(observationLoading)return;
    observationLoading=true;observationMessage.textContent="Loading observations…";
    try{
      const data=await get(proofApi+"?offset="+offset);
      observationOffset=offset;observationsLoaded=true;
      observations.replaceChildren(...data.items.map(r=>evidenceEntry(r.experimentId)));
      observationMessage.textContent=data.total?(offset+1)+"–"+(offset+data.items.length)+" of "+data.total:"No current observations.";
      before.disabled=offset===0;after.disabled=offset+data.items.length>=data.total;
    }catch(error){observationMessage.textContent=error.message;observations.append(button("Try again",()=>loadObservations(offset)));}
    finally{observationLoading=false;}
  }
  current.addEventListener("toggle",()=>{if(current.open&&!observationsLoaded)void loadObservations(0);});
  const comparisonPanel=disclosure("Private offer comparison",
    note("Checked "+(comparison?.checkedAt?new Date(comparison.checkedAt).toLocaleString():"Unconfirmed")),
    note("Live selection · "+(comparison?.liveSelection??"unproven")),
    note("Primary hypothesis · "+(comparison?.primary?"Experiment "+comparison.primary.experimentId+" · "+comparison.primary.decision:"Unconfirmed")),
    note("Validated fallback · "+(comparison?.fallback?"Experiment "+comparison.fallback.experimentId:"No current validated fallback")),
    note("Private research does not authorize outreach, publication, spending, quotes or delivery."),
    ...(comparison?.candidates??[]).map(c=>el("section","ws-stack-small",
      note("Candidate · Experiment "+c.experimentId+" · "+(c.decision??"Saved "+c.savedDecision)),
      note("Validation · "+(c.decisionStatus==="current"?"Current":"Requires refresh; saved decision is not current")),
      note("Buyer problem · "+c.problem),note("Evidence source · "+(c.source??"Unconfirmed")),
      note("Observed · "+(c.observedAt?new Date(c.observedAt).toLocaleString():"Unconfirmed")+" · "+c.recency),
      note("Substitute · "+c.substitute),note("Scope · "+(c.scope??"Unrecorded")),
      note("Response route · "+(c.responseRoute??"Unconfirmed")),note("Recipient permission · "+c.recipientPermission),
      note("Existing service score · "+(c.existingScore===null?"Not comparable":c.existingScore)+" · "+c.existingScoreReason),
      note("Price · "+c.price),note("Cost · "+c.cost),note("Settlement · "+c.settlement),note("Delivery capacity · "+c.deliveryCapacity),
      note("Reason · "+c.reason),note("Next fact · "+c.nextStep))));
  const panel=disclosure("Offer validation",note("A test decision permits private validation only. Team funding and delivery retain their existing approvals."),
    comparisonPanel,current,message,rows,el("div","ws-actions",prev,next,all));
  function distribution(selection){
    if(!selection)return note("Distribution · No current recommendation. Refresh offer validation.");
    const names=new Map(selection.comparisons.map(c=>[c.id,c.name]));
    return disclosure("Distribution recommendation",
      note("Preferred · "+(names.get(selection.preferred)||"Unconfirmed")),
      note("Selected · "+(names.get(selection.selected)||"None")),
      note("Fallback · "+(names.get(selection.fallback)||"None")),
      note(selection.reason),note("Fallback conditions · "+selection.fallbackCondition),
      ...selection.comparisons.map(c=>disclosure(c.name+" · "+c.status,
        note("Demand · "+c.demand),note("Cost · "+c.cost),note("Settlement · "+c.settlement),
        note("Eligibility · "+c.eligibility),...c.steps.map(s=>note(s.status+" · "+s.detail)))));
  }
  function render(data){
    rows.replaceChildren(...data.items.map(d=>{
      const item=disclosure("Experiment "+d.experimentId+" · "+d.decision,
        note("Checked "+new Date(d.checkedAt).toLocaleString()),note(d.reason),note("Next step · "+d.nextStep),
        note("Buyer · "+d.buyer),note("Problem · "+d.problem),note("Source · "+(d.source||"Unconfirmed")),
        note("Observed · "+(d.observedAt?new Date(d.observedAt).toLocaleString():"Unconfirmed")),
        note("Trigger · "+d.trigger),note("Contact route · "+d.contact),note("Price · "+d.price),
        note("Expected costs · "+d.expectedCosts),note("Available slots · "+d.availableSlots),
        note("Payment path · "+d.paymentPath),distribution(d.channelSelection),el("pre","ws-meta",d.sample),
        ...(d.reviewEvidence?[note("Evidence · "+(d.reviewEvidence.current?"Current":"Stale")+" · "+new Date(d.reviewEvidence.observedAt).toLocaleString()),
          note("Workaround · "+d.reviewEvidence.workaround)]:[]),
        button("Decision history",()=>load(0,d.experimentId)));
      return item;
    }));
    message.textContent=data.total ? (offset+1)+"–"+(offset+data.items.length)+" of "+data.total+(scope?" recorded decisions":" experiments")
      : "No recorded offer decisions yet.";
    prev.disabled=offset===0;
    next.disabled=offset+data.items.length>=data.total;
    all.disabled=scope===undefined;
  }
  async function load(start,id){
    if(loading)return;
    loading=true;
    message.textContent="Loading decisions…";
    try{
      const data=await get(api+"?offset="+start+(id===undefined?"":"&experimentId="+id));
      offset=start;scope=id;render(data);
    }catch{message.textContent="Decision records unavailable. Refresh commercial operations to retry.";}
    finally{loading=false;}
  }
  if(initial)render(initial);
  else message.textContent="Decision records unavailable.";
  return panel;
}
