import { askChief } from "./command-entry.js";
import {portfolioScoreboard} from "./portfolio-scoreboard.js";
import { finderPanel } from "./commercial-finders.js";
import {el,get,button,link,primary,aud} from "./workspace-ui.js";
import {stack,field,disclosure,toggle,status} from "./workspace-library.js";

import {offerValidationPanel} from "./offer-validation.js";
import {commercialProofPanels} from "./commercial-proof.js";

const api="/api/commercial-operation";
const amount=value=>value==null?"Unreconciled":aud(value);
const note=text=>el("p","ws-meta",text);

function businesses(summary){
  if(!summary)return note("Business records unavailable.");
  const title=s=>"Businesses · "+s.active.toLocaleString()+" of "+s.capacity.toLocaleString()+" active · "+
    s.profitable.toLocaleString()+" with positive contribution · "+s.retired.toLocaleString()+" retired";
  const rows=stack(),range=note(""),alert=note("");
  range.setAttribute("role","status");
  alert.setAttribute("role","alert");
  let view="active",offset=0,pending=false;
  const switchView=button("Show retired",()=>load(view==="active"?"retired":"active",0));
  const previous=button("Previous",()=>load(view,offset-10));
  const next=button("Next",()=>load(view,offset+10));
  const refresh=button("Reload list",()=>load(view,offset));
  previous.disabled=next.disabled=true;
  const panel=disclosure(title(summary),note("Contribution is shown before shared costs."),el("div","ws-actions",switchView,refresh),range,alert,rows,
    el("div","ws-actions",previous,next));
  panel.addEventListener("toggle",()=>{if(panel.open)void load(view,offset);});
  function sellerPanel(businessId){
    const content=stack(), message=note("");
    message.setAttribute("role","status");
    const panel=disclosure("Seller, catalogue and support",content,message);
    let loading=false;
    const endpoint=api+"/business-seller";
    async function load(command){
      if(loading)return;
      loading=true;
      try{
        let data=await get(command?endpoint:endpoint+"?businessId="+encodeURIComponent(businessId),
          command?{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({...command,businessId})}:undefined);
        if(command)data=await get(endpoint+"?businessId="+encodeURIComponent(businessId));
        const seller=data.seller;
        const parts=[note("Seller · "+seller.brand),note("Inbox · "+(seller.inbox||"Not connected")),
          ...seller.catalogue.map(c=>note(c.name+" · "+amount(c.priceCents)+" · "+c.scope))];
        if(seller.enquirySubject)parts.push(note("Enquiry subject · "+seller.enquirySubject));
        if(!seller.inbox && data.accounts?.length){
          for(const account of data.accounts)parts.push(button("Connect "+account,()=>load({account,confirmed:true})));
        }
        if(!seller.inbox && !data.accounts?.length)parts.push(note("Connect a sales inbox in Settings."));
        parts.push(disclosure("Enquiry and reply history",...(data.support||[]).map(s=>note(s.kind+" · "+s.id+" · "+new Date(s.at).toLocaleString()))));
        parts.push(disclosure("Orders",...(data.orders||[]).map(o=>{
          const p=o.acceptedProposal;
          return disclosure(o.reference+" · "+o.serviceId+" · "+amount(o.priceCents),
            ...(p?[note("Accepted proposal "+p.revision+" · "+p.currency+" · "+p.seller.name),
              note(p.scope),note("Inputs · "+p.inputs),note("Exclusions · "+p.exclusions),
              note(p.deliveryBy?"Delivery by "+p.deliveryBy+" (UTC).":"Delivery within "+p.turnaroundHours+" hours after confirmed payment and approved input."),
              note("Acceptance · "+p.acceptance)]:[note("Legacy order. Review the original invoice.")]));
        })));
        parts.push(disclosure("Support outcomes",...(data.notes||[]).map(n=>note(n.kind+" · "+n.reference+" · "+new Date(n.at).toLocaleString()))));
        if(data.orders?.length){
          const form=document.createElement("form");
          const orderField=field("Order",{options:data.orders.map(o=>o.reference)}),
            kindField=field("Support outcome",{options:["feedback","correction","resolved"]}),
            evidenceField=field("Buyer feedback or correction evidence",{type:"textarea",hint:"Record what the buyer reported."}),
            minutesField=field("Actual support minutes",{type:"number",value:"0"}),
            costField=field("Attributed support cost",{type:"number",value:"0"}),
            costEvidenceField=field("Support cost evidence",{type:"textarea",hint:"Name the cost source or confirm zero cost."});
          const order=orderField.querySelector("select"),kind=kindField.querySelector("select"),
            evidence=evidenceField.querySelector("textarea"),minutes=minutesField.querySelector("input"),
            costCents=costField.querySelector("input"),costEvidence=costEvidenceField.querySelector("textarea");
          order.replaceChildren(...data.orders.map(o=>{const option=new Option(o.reference,o.reference);option.dataset.currency=o.currency;return option;}));
          evidence.required=true;evidence.maxLength=1200;
          minutes.min="0";minutes.max="1440";minutes.step="1";minutes.required=true;
          costCents.min="0";costCents.max="100000000";costCents.step="1";costCents.required=true;
          const currencyLabel=()=>"Attributed support cost in "+(order.selectedOptions[0]?.dataset.currency||"order currency")+" cents";
          costField.firstElementChild.textContent=currencyLabel();
          order.addEventListener("change",()=>costField.firstElementChild.textContent=currencyLabel());
          costEvidence.required=true;costEvidence.maxLength=500;
          const confirm=document.createElement("input");confirm.type="checkbox";confirm.required=true;
          const label=document.createElement("label");label.append(confirm," Confirm this is the actual customer outcome");
          const submit=document.createElement("button");submit.type="submit";submit.textContent="Record support outcome";
          form.append(orderField,kindField,evidenceField,minutesField,costField,costEvidenceField,label,submit);
          form.addEventListener("submit",e=>{e.preventDefault();void load({action:"support",reference:order.value,
            kind:kind.value,evidence:evidence.value,minutes:Number(minutes.value),costCents:Number(costCents.value),
            currency:order.selectedOptions[0]?.dataset.currency,
            costEvidence:costEvidence.value,confirmed:confirm.checked,requestId:crypto.randomUUID()});});
          parts.push(disclosure("Record support outcome",form));
        }
        content.replaceChildren(...parts);
        message.textContent=command?"Saved.":"";
      }catch(e){message.textContent=e.message;}
      finally{loading=false;}
    }
    panel.addEventListener("toggle",()=>{if(panel.open)void load();});
    return panel;
  }
  function row(v){
    const state={active:"Active",profitable:"Positive contribution",retired:"Retired"}[v.state];
    const item=disclosure(v.name+" · "+state+" · "+amount(v.netCents),
      note(v.reason),note("Manager · "+v.managerId+" · Generation "+v.generation),note("Business · "+v.id));
    const details=item.lastElementChild;
    const ask = askChief("business", v.id);
    if (ask) details.append(ask);
    if(v.lesson)details.append(note(v.lesson));
    if(v.predecessor)details.append(note("Replaces "+v.predecessor));
    if(v.successor)details.append(note("Replaced by "+v.successor));
    if(v.jobId)details.append(note("Assignment reference · "+v.jobId));
    if(v.name.includes(" · "))details.append(sellerPanel(v.id));
    return item;
  }
  async function load(target,start){
    if(pending)return;
    pending=true;
    alert.textContent="";
    if(!rows.childElementCount)range.textContent="Loading businesses…";
    rows.setAttribute("aria-busy","true");
    try{
      const data=await get(api+"/ventures?offset="+start+"&view="+target);
      const items=data.items.map(row);
      const total=data[target];
      view=target;
      offset=data.offset;
      panel.querySelector("summary").textContent=title(data);
      switchView.textContent=view==="active"?"Show retired":"Show active";
      range.textContent=items.length?(offset+1)+"–"+(offset+items.length)+" of "+total+" "+view:
        total?"The list changed. Return to the previous page.":"No "+view+" businesses.";
      rows.replaceChildren(...items);
      const focus=document.activeElement;
      previous.disabled=offset===0;
      next.disabled=offset+items.length>=total;
      if((focus===previous||focus===next)&&focus.disabled)(focus===previous?next:previous).focus();
    }catch{
      if(!rows.childElementCount)range.textContent="";
      alert.textContent=rows.childElementCount?"Refresh failed. Showing last known businesses.":"Business list unavailable. Try again.";
    }finally{
      rows.removeAttribute("aria-busy");
      pending=false;
    }
  }
  return panel;
}

function subscriptionPanel(){
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  const panel=disclosure("Recurring subscriptions",message,content);
  let loading=false;
  async function load(command){
    if(loading)return;
    loading=true;
    try{
      const data=await get("/api/subscriptions",command?{method:"POST",mode:"cors",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}:undefined);
      const business=document.createElement("select");
      business.setAttribute("aria-label","Business");
      for(const b of data.businesses)business.add(new Option(b.brand+" · "+b.template,b.id));
      const terms=note(""),selected=()=>data.businesses.find(b=>b.id===business.value);
      const showTerms=()=>{const b=selected();terms.textContent=b?amount(b.amountCents)+" per month · "+b.scope:"No approved Business available.";};
      business.addEventListener("change",showTerms);showTerms();
      const buyer=field("Buyer email"),input=field("Authorised input",{type:"textarea"}),proof=field("Independent buyer evidence (optional)");
      const submit=button("Prepare recurring offer",()=>load({businessId:business.value,
        buyer:buyer.querySelector("input").value,input:input.querySelector("textarea, input").value,independenceEvidence:proof.querySelector("input").value,approved:true}),primary);
      submit.disabled=true;
      const form=stack(note("The buyer must authorise the exact monthly terms on the private buyer page."),
        business,terms,buyer,input,proof,toggle("I approve this Business’s fixed service and monthly price for this buyer.",false,on=>{submit.disabled=!on||!business.value;}),submit);
      const cohorts=disclosure("Retention by first paid month",...(data.retention?.cohorts||[]).map(c=>
        stack(el("strong","",c.month+" · "+c.businessId+" · "+(c.mode==="test"?"Test":"Live")),
          note(c.retainedBuyers+" of "+c.eligibleBuyers+" due buyers returned · "+c.cancelledBuyers+" cancelled"),
          note(c.settledPeriods+" settled periods · "+c.deliveredPeriods+" output releases · "+amount(c.netCents)))));
      if(!data.retention?.cohorts?.length)cohorts.lastElementChild.append(note("No verified paid cohorts yet."));
      const receipts=disclosure("Recurring period receipts",...data.offers.map(o=>{
        const stop=button("Stop future renewals",()=>load({action:"cancel",id:o.id,approved:true}));
        stop.disabled=true;
        return disclosure(o.business+" · "+amount(o.amountCents)+" per month",
        note(o.cancelAt?"Cancellation requested":"Authorised "+(o.authorisedAt?"by buyer":"pending")),
        note(o.mode==="test"?"Test provider":"Provider · "+(o.mode||"Not authorised")),
        ...(o.cancelledAt?[]:[toggle("Confirm stopping future renewals.",false,on=>{stop.disabled=!on;}),stop]),
        ...o.periods.map(p=>note(p.invoiceId+" · "+new Date(p.start).toLocaleDateString()+" · "+amount(p.amountCents)+" · "+p.state+
          (p.refundedCents?" · Refunded "+amount(p.refundedCents):""))));}));
      content.replaceChildren(form,cohorts,receipts,button("Refresh subscriptions",()=>load()));
      if(data.created)content.prepend(note("Private buyer link. Share only with the intended buyer."),
        link("Open buyer terms",data.created.url));
      message.textContent=command?"Offer prepared.":"";
    }catch(e){message.textContent=e.message||"Subscriptions unavailable.";}
    finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!content.childElementCount)void load();});
  return panel;
}

function servicePanel(fleetLaunch){
  const content=stack(),alert=note(""),receipt=stack();
  alert.setAttribute("role","status");
  alert.tabIndex=-1;
  const refresh=button("Refresh services",()=>load());
  const panel=disclosure("Services and orders",alert,receipt,content,refresh);
  const value=wrapper=>wrapper.querySelector("input,textarea").value;
  const post=body=>({method:"POST",mode:"cors",referrerPolicy:"same-origin",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  let busy=false;
  panel.addEventListener("toggle",()=>{
    if(panel.open&&!content.childElementCount)void load();
    if(!panel.open)receipt.replaceChildren();
  });
  function approval(label,text,command){
    const submit=button(text,()=>load(command()),primary);
    submit.disabled=true;
    return stack(toggle(label,false,on=>{submit.disabled=!on;}),submit);
  }
  async function download(token){
    try{
      const response=await fetch(api+"/service-file",{...post({token}),cache:"no-store"});
      if(!response.ok)throw Error();
      const filename=/filename="?([a-zA-Z0-9._-]+)/.exec(response.headers.get("Content-Disposition")||"")?.[1];
      const url=URL.createObjectURL(await response.blob());
      const a=link("Download",url);
      a.download=filename||"service-file";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch{
      alert.textContent="File unavailable. Check settlement and refresh the order.";
      alert.focus();
    }
  }
  function invoice(data){
    const text=field("Private invoice",{type:"textarea",value:data.invoice});
    text.querySelector("textarea").readOnly=true;
    receipt.append(text);
    if(data.paymentUrl){
      const payment=field(data.checkoutMode==="test"?"Test checkout link":"Hosted checkout link",{value:data.paymentUrl});
      payment.querySelector("input").readOnly=true;
      receipt.append(payment,note("Share only with the buyer named on this order."));
    }
    if(data.url){
      const address=field("Buyer delivery link",{value:data.url});
      address.querySelector("input").readOnly=true;
      receipt.append(address,note("Only share this link with the buyer. Anyone with the link can access the paid file."));
    }else receipt.append(note("Buyer delivery is not connected."));
    const order=data.orders.find(o=>o.reference===data.reference) ||
      data.orders.find(o=>data.token.startsWith(o.reference+"."));
    if(order?.paid && order.ready && !order.reversed && !order.review)
      receipt.append(button("Download private copy",()=>download(data.token)));
    receipt.append(button("Hide invoice",()=>receipt.replaceChildren()));
  }
  async function load(command){
    if(busy)return;
    busy=true;
    content.inert=true;
    refresh.disabled=true;
    receipt.replaceChildren();
    alert.textContent="Checking services…";
    try{
      if(command?.action==="cost"&&!Number.isSafeInteger(command.cents))throw Error("Enter the total cost in AUD.");
      const data=await get(api+"/services",command?post(command):undefined);
      const body=render(data);
      if(data.invoice)invoice(data);
      content.replaceChildren(body);
      alert.textContent=command?(data.blocked?data.reason:data.invoice?"Invoice ready.":"Saved."):"";
    }catch(error){
      alert.textContent=error.message||"Services unavailable. Refresh to retry.";
    }finally{
      busy=false;
      content.inert=false;
      refresh.disabled=false;
      if(alert.textContent)alert.focus();
    }
  }
  function render(data){
    const selected=new Set(data.ids);
    const lookup=id=>data.services.find(s=>s.id===id);
    const names=id=>lookup(id)?.name||id;
    const options=data.services.map(s=>stack(
      toggle(s.name+" · "+amount(s.priceCents),selected.has(s.id),on=>on?selected.add(s.id):selected.delete(s.id)),
      note(s.scope),note(s.inputGuide)));
    const choices=disclosure("Approved services · "+data.ids.length,...options,
      approval("I approve these services and fixed prices for future offers.","Save services",()=>({
        action:"select",ids:[...selected],version:data.version,catalogue:data.catalogue,confirmed:true,
      })));
    const ranks=disclosure("Chief’s ranking",...data.ranks.map((r,i)=>stack(
      el("strong","",(i+1)+". "+names(r.serviceId)),note(r.reason))));
    if(!data.ranks.length)ranks.lastElementChild.append(note("Waiting for evidence."));
    const retentionMetrics=(data.retention?.retentionCohorts||[]).map(c=>{
      const windows=c.observationWindows.map(w=>note("Eligible window · "+new Date(w.startsAt).toISOString()+" to "+
        new Date(w.endsAt).toISOString()+" · "+(w.eligible?"mature":"still observing")+
        (w.repeatAfterDays===null?"":" · repeated after "+w.repeatAfterDays+" days")));
      return stack(
        el("strong","",c.month+" · "+c.businessId+" · "+c.currency+" · "+c.observationPeriodDays+"-day observed window"),
        note(c.repeatOrganizations+" of "+c.eligibleOrganizations+" eligible independent organisations repeated"+
          (c.repeatRate===null?" · rate pending":" · "+(c.repeatRate*100).toFixed(1)+"%")),
        note("Observed through "+c.observedThrough+" · "+c.repeatTimeSamples+" repeat times · median "+
          (c.medianTimeToRepeatDays===null?"unknown":c.medianTimeToRepeatDays+" days")),
        note("Accepted orders "+c.acceptedOrders+" · support "+c.supportOutcomes+" outcomes · "+
          (c.supportMinutes===null?"support time unknown":c.supportMinutes+" support minutes")+" · support cost "+
          (c.supportCostCents===null?"unknown":c.currency+" "+(c.supportCostCents/100).toFixed(2))),
        stack(note("Net receipts "+c.currency+" "+(c.netReceiptsCents/100).toFixed(2)+" · costs "+
          (c.costEvidenceStatus==="complete"?c.currency+" "+(c.attributedCostCents/100).toFixed(2):"unknown")+" · contribution "+
          (c.netContributionCents===null?"unknown":c.currency+" "+(c.netContributionCents/100).toFixed(2))),...windows));
    });
    const retention=disclosure("Customer repeat offers",
      ...(data.retention?.candidates||[]).map(c=>stack(
        el("strong","",c.offer+" · "+c.reference),note(c.scope),note(c.rationale),
        note(c.followUpOn?"Requested follow-up · "+c.followUpOn:"Follow-up permission not recorded."))),
      ...(data.retention?.links||[]).map(r=>note(r.reference+" · Original order "+r.originalReference+
        " · Verified repeat revenue "+(r.currency||"")+" "+(r.repeatCents/100).toFixed(2))),
      ...(data.retention?.orderCohorts||[]).map(c=>note(c.month+" · "+c.businessId+" · "+c.currency+
        " · "+c.repeatBuyers+" repeat buyers · "+c.deliveredOrders+" accepted deliveries · "+
        (c.repeatCents/100).toFixed(2)+" repeat revenue")),
      ...retentionMetrics);
    if(!data.retention?.candidates?.length && !data.retention?.links?.length && !data.retention?.orderCohorts?.length &&
       !data.retention?.retentionCohorts?.length)
      retention.lastElementChild.append(note("No eligible repeat offers or verified repeat orders."));
    const body=stack(choices,ranks,retention);
    const proposals=disclosure("Proposal capacity and revisions");
    const number=(label,initial)=>field(label,{type:"number",value:String(initial)});
    for(const s of data.services.filter(s=>selected.has(s.id))){
      const current=data.proposals.capacity.find(c=>c.serviceId===s.id && (!c.currency || c.currency==="AUD"));
      const minutes=number("Minutes per order",current?.minutes??s.minutes);
      const hourly=number("All-in labour cost (AUD per hour)",(current?.hourlyCents??0)/100);
      const other=number("Other cost per order (AUD)",(current?.otherCents??0)/100);
      const available=number("Minutes available for this service",current?.availableMinutes??0);
      const timing=number("Minimum delivery hours",current?.turnaroundHours??48);
      const until=field("Review valid until (UTC)",{type:"date",value:current?new Date(current.validUntil).toISOString().slice(0,10):""});
      const evidence=field("Cost and capacity evidence",{type:"textarea",value:current?.evidence??""});
      proposals.lastElementChild.append(disclosure(s.name+" · capacity",minutes,hourly,other,available,timing,until,evidence,
        approval("I verified the achievable cost and dedicated available time.","Save capacity",()=>({
          action:"capacity",serviceId:s.id,minutes:Number(value(minutes)),hourlyCents:Math.round(Number(value(hourly))*100),
          otherCents:Math.round(Number(value(other))*100),availableMinutes:Number(value(available)),
          turnaroundHours:Number(value(timing)),validUntil:Date.parse(value(until))+86400000-1,evidence:value(evidence),approved:true,
        }))));
      const usdHours=number("Minutes per order",s.minutes),usdHourly=number("Labour cost (USD per hour)",0);
      const usdOther=number("Other cost per order (USD)",0),usdAvailable=number("Available minutes",0);
      const usdTiming=number("Minimum delivery hours",48),usdMax=number("Approved maximum price (USD)",0);
      const usdTax=number("Tax rate in basis points",0),usdTaxProof=field("USD tax treatment evidence",{type:"textarea"});
      const usdEvidence=field("Measured USD costs and capacity evidence",{type:"textarea"});
      const usdUntil=field("Review valid until (UTC)",{type:"date"});
      proposals.lastElementChild.append(disclosure(s.name+" · USD capacity",usdHours,usdHourly,usdOther,usdAvailable,
        usdTiming,usdMax,usdTax,usdTaxProof,usdEvidence,usdUntil,
        approval("I independently approved these USD costs, tax treatment and maximum price.","Save USD capacity",()=>({
          action:"capacity",serviceId:s.id,currency:"USD",minutes:Number(value(usdHours)),
          hourlyCents:Math.round(Number(value(usdHourly))*100),otherCents:Math.round(Number(value(usdOther))*100),
          availableMinutes:Number(value(usdAvailable)),turnaroundHours:Number(value(usdTiming)),
          maxPriceCents:Math.round(Number(value(usdMax))*100),taxBps:Number(value(usdTax)),
          taxEvidence:value(usdTaxProof),evidence:value(usdEvidence),validUntil:Date.parse(value(usdUntil))+86400000-1,approved:true,
        }))));
    }
    for(const d of data.proposals.drafts){
      const s=lookup(d.serviceId);
      if(!s)continue;
      const p=d.proposal;
      const stages=field("Agreed stages (optional JSON array of label, amountCents and input)",{type:"textarea",value:p?.milestones?JSON.stringify(p.milestones.map(({label,amountCents,input})=>({label,amountCents,input})),null,2):""});
      const currency=field("Currency",{options:["AUD","USD"],value:p?.currency??"AUD"});
      const price=number("Price in selected currency",(p?.priceCents??s.priceCents)/100);
      const hours=number("Delivery hours",p?.turnaroundHours??48);
      const deliveryBy=field("Exact delivery date (UTC, optional)",{type:"date",value:p?.deliveryBy??""});
      proposals.lastElementChild.append(disclosure("Draft · "+s.name+" · "+(p?"revision "+p.revision:"Needs review"),
        ...(p?[note("Viable floor "+(p.currency==="USD"?"USD $"+(p.floorCents/100).toFixed(2):amount(p.floorCents))),note(p.body)]:[note("Record capacity, then prepare the proposal.")]),
        currency,price,hours,deliveryBy,stages,approval("I checked these exact terms.","Save revision",()=>({
          action:"revise",messageId:d.messageId,currency:value(currency),priceCents:Math.round(Number(value(price))*100),
          turnaroundHours:Number(value(hours)),approved:true,...(value(deliveryBy)?{deliveryBy:value(deliveryBy)}:{}),
          ...(value(stages).trim()?{milestones:JSON.parse(value(stages))}:{}),
        }))));
    }
    for(const e of data.proposals.exceptions)
      proposals.lastElementChild.append(stack(note(e.reason),note(e.recommendation)));
    body.append(proposals);
    if(!data.deliveryConfigured)body.append(note("Buyer delivery is not connected."));
    const requests=disclosure("Buyer requests · "+data.requests.length);
    for(const r of data.requests){
      const s=lookup(r.serviceId);
      if(!s)continue;
      const input=field("Approved source text",{type:"textarea",hint:s.inputGuide});
      requests.lastElementChild.append(disclosure(r.organization+" · "+s.name+" · "+amount(s.priceCents),
        note(r.reply),input,
        approval("I verified acceptance and the buyer’s permission to use this input.","Issue invoice",()=>({
          action:"issue",leadId:r.leadId,replyId:r.replyId,serviceId:r.serviceId,experimentId:r.experimentId,
          input:value(input),approved:true,inputApproved:true,
        }))));
    }
    if(!data.requests.length)requests.lastElementChild.append(note("No requests awaiting review."));
    const orders=disclosure("Orders · "+data.orders.length);
    if(!data.orders.length)orders.lastElementChild.append(note("No service invoices yet."));
    for(const o of data.orders){
      const {reference}=o;
      const state=o.reversed?"Reversed":o.review?"Review required":!o.paid?"Awaiting payment":
        o.accepted?"Accepted":o.transmittedAt?"Transmitted":o.ready?"Ready":"Preparing";
      const currency=o.acceptedProposal?.currency??"AUD";
      const displayPrice=currency==="USD"?"USD $"+(o.priceCents/100).toFixed(2):amount(o.priceCents);
      const item=disclosure(names(o.serviceId)+" · "+displayPrice+" · "+state,
        note(reference+" · "+new Date(o.issuedAt).toLocaleDateString()),
        note("GST "+amount(o.gstCents)+" · Costs "+amount(o.costCents)),
        button("View invoice",()=>load({action:"invoice",reference})));
      const details=item.lastElementChild;
      if(o.acceptedProposal){
        const p=o.acceptedProposal;
        details.append(disclosure("Accepted proposal "+p.revision,note(p.seller.name+" · "+p.currency),
          note(p.scope),note("Inputs · "+p.inputs),note("Exclusions · "+p.exclusions),
          note(p.deliveryBy?"Delivery by "+p.deliveryBy+" (UTC).":"Delivery within "+p.turnaroundHours+" hours after confirmed payment and approved input."),
          note(p.acceptance)));
      }
      const journey=disclosure("Buyer journey evidence",
        note("Buyer · "+(o.acceptedProposal?.recipient||"Unconfirmed")),
        note("Payment · "+(o.paymentState??"Unconfirmed")),
        note("Production · "+(o.productionState??"Unconfirmed")),
        note("Delivery · "+(o.deliveryState??"Unconfirmed")),
        note("Delivery acceptance · "+(o.deliveryAcceptanceState??"Unconfirmed")),
        note("Sale · "+(o.saleState==="accepted"?"Accepted":o.saleState==="pending"?"Pending":"Unconfirmed")));
      if(fleetLaunch!=null)journey.lastElementChild.append(note("Historical fleet launch · "+new Date(fleetLaunch).toLocaleString()));
      if(o.transmittedAt)journey.lastElementChild.append(note("Transmission · "+new Date(o.transmittedAt).toLocaleString()));
      if(o.buyerAcceptance)journey.lastElementChild.append(note("Buyer acceptance · Version "+o.buyerAcceptance.version+
        " · "+new Date(o.buyerAcceptance.at).toLocaleString()));
      if(o.recordedAcceptance)journey.lastElementChild.append(note(o.accepted && !o.buyerAcceptance
        ?"Owner-recorded acceptance on file.":"Earlier owner-recorded acceptance on file."));
      if(o.reversed)journey.lastElementChild.append(note("Payment reversed. Delivery access is suspended. Earlier evidence remains on record."));
      if(o.review)journey.lastElementChild.append(note("Order requires review."));
      item.addEventListener("toggle",()=>{if(!item.open)journey.open=false;});
      const evidence=o.acceptedProposal?.quoteEvidence;
      if(evidence){
        const {offer,capacity:c}=evidence;
        const proof=offer?.reviewEvidence;
        const money=(currency,minor)=>currency+" "+(minor/100).toFixed(2);
        journey.lastElementChild.append(disclosure("Quote-time evidence",
          note("Checked · "+new Date(evidence.checkedAt).toLocaleString()),
          note("Seller · "+o.acceptedProposal.seller.name+" · "+o.acceptedProposal.seller.abn),
          ...(offer?[note("Experiment "+offer.experimentId+" · Observation "+offer.observationId),
            note("Observed · "+new Date(offer.observedAt).toLocaleString()),
            note("Market · "+(offer.buyer||"Unconfirmed")),note("Problem · "+(offer.problem||"Unknown")),
            note("Source · "+(offer.source||"Unconfirmed"))]:[note("Quote-time buyer observation unconfirmed."),note("Market · Unconfirmed")]),
          ...(proof?[note("Sourced evidence at quote · "+(proof.current?"Current":"Stale")+" · "+new Date(proof.observedAt).toLocaleString()),
            note("Buyer problem · "+proof.buyerProblem),note("Urgency · "+proof.urgency),note("Workaround · "+proof.workaround),
            note("Price · "+money(proof.price.currency,proof.price.amountMinor)+" · "+proof.price.source),
            note("Cost floor · "+money(proof.cost.currency,proof.costFloorMinor)+" · "+proof.cost.source),
            note("Labour · "+proof.cost.labourMinutes+" min at "+money(proof.cost.currency,proof.cost.hourlyMinor)+" per hour · Cash · "+money(proof.cost.currency,proof.cost.cashMinor)),
            note("Payment terms · "+proof.payment.terms+" · "+proof.payment.source)]:[note("Sourced offer evidence unconfirmed.")]),
          note("Capacity revision "+c.revision+" · Recorded "+new Date(c.recordedAt).toLocaleString()),
          note("Total capacity · "+c.availableMinutes+" min · Committed · "+c.usedMinutes+" min · Remaining slots · "+c.availableSlots),
          note("Delivery · "+c.minutes+" min · Floor · "+money(o.acceptedProposal.currency,c.floorCents)),
          note("Capacity evidence · "+c.evidence),note("Valid until · "+new Date(c.validUntil).toLocaleString())));
      }else journey.lastElementChild.append(note("Quote-time evidence unavailable or unconfirmed."));
      details.append(journey);
      if(o.milestones){
        for(const s of o.milestones){
          const stage=disclosure("Stage "+(s.ordinal+1)+" · "+s.label,
            note(currency+" $"+(s.amountCents/100).toFixed(2)+" · "+s.filename),
            note((s.paid?"Settled":s.reversed?"Reversed":"Outstanding")+" · "+(s.released?"Released":s.eligible?"Available":"Locked")),
            button("View stage invoice",()=>load({action:"invoice",reference:s.reference})));
          const part=stage.lastElementChild;
          if(!s.paid && !s.reversed && !s.checkout && currency==="AUD"){
            const statement=field("Bank statement ID"),money=field("Amount received (AUD)"),date=field("Settlement date",{type:"date"});
            part.append(disclosure("Confirm stage settlement",statement,money,date,
              approval("I matched this exact stage deposit.","Confirm deposit",()=>({action:"confirm-milestone",reference:s.reference,
                statementId:value(statement).trim(),amountAud:value(money).trim(),date:value(date),approved:true}))));
          }
          if(!s.checkout){
            for(const provider of ["stripe","paypal"])if(s[provider]?.state==="configured")
              part.append(approval("I approve this stage’s "+s[provider].mode+" checkout.","Prepare "+provider,()=>({
                action:"checkout",reference:s.reference,provider,approved:true})));
            if(s.onlinepay?.state==="configured" && currency==="AUD")
              part.append(approval("I approve this stage’s "+s.onlinepay.mode+" OnlinePay checkout.","Prepare OnlinePay",()=>({
                action:"checkout",reference:s.reference,provider:"onlinepay",approved:true})));
          }else if(["stripe","paypal","onlinepay"].includes(s.checkout.provider)){
            part.append(button("View checkout link",()=>load({action:"invoice",reference:s.reference})),
              approval("Check the provider’s stage payment.","Verify payment",()=>({action:"reconcile-checkout",reference:s.reference,approved:true})));
            if(s.checkout.mode==="live" && s.checkout.paymentId && ["settled","captured","refunded"].includes(s.checkout.state)){
              const statement=field("Existing bank statement ID");
              part.append(approval("I verified the bank entry for this stage.","Match bank evidence",()=>({
                action:"match-bank-evidence",reference:s.reference,approved:true,paymentId:s.checkout.paymentId,
                sellerAbn:s.checkout.binding.seller.abn,statementId:value(statement).trim()})));
            }
          }
          if(s.paid && (!s.checkout || s.checkout.provider==="bank")){
            const reason=field("Bank reversal evidence");
            part.append(approval("I verified the reversal.","Record reversal",()=>({action:"reverse-milestone",
              reference:s.reference,reason:value(reason).trim(),approved:true})));
          }
          if(s.correctionPending){
            const evidence=field("Buyer correction resolution evidence");
            part.append(note("Correction awaiting review."),approval("I verified the agreed output and the buyer’s correction resolution.",
              "Resolve correction",()=>({action:"resolve-milestone-correction",reference:s.reference,evidence:value(evidence).trim(),approved:true})),evidence);
          }
          details.append(stage);
        }
        if(o.paid && o.transmittedAt && !o.accepted && !o.recordedAcceptance && !o.review){
          const proof=field("Buyer confirmation reference");
          details.append(approval("The buyer confirmed all agreed stages.","Record acceptance",()=>({
            action:"accept-milestones",reference,evidence:value(proof).trim(),approved:true})));
        }
      }
      if(o.milestones){orders.lastElementChild.append(item);continue;}
      if(o.acceptedProposal && !o.paid && !o.reversed){
        details.append(note("Stripe · "+(o.stripe.state==="configured"?o.stripe.mode+" configured":"Unavailable")+
          (o.checkout?" · "+o.checkout.provider+" · "+o.checkout.state:"")));
        if(!o.checkout && o.stripe.state==="configured")
          details.append(approval("I approve this seller’s "+o.stripe.mode+" checkout for the exact order.","Prepare hosted checkout",()=>({
            action:"checkout",reference,provider:"stripe",approved:true,
          })));
        if(!o.checkout && o.onlinepay?.state==="configured" && currency==="AUD")
          details.append(approval("I approve this seller’s "+o.onlinepay.mode+" OnlinePay checkout for the exact order.","Prepare OnlinePay checkout",()=>({
            action:"checkout",reference,provider:"onlinepay",approved:true,
          })));
        details.append(note("PayPal · "+(o.paypal?.state==="configured"?o.paypal.mode+" configured":"Unavailable")));
        if(!o.checkout && o.paypal?.state==="configured")
          details.append(approval("I approve this seller’s "+o.paypal.mode+" PayPal checkout for the exact order.","Prepare PayPal checkout",()=>({
            action:"checkout",reference,provider:"paypal",approved:true,
          })));
        if(["stripe","paypal","onlinepay"].includes(o.checkout?.provider)){
          details.append(button("View checkout link",()=>load({action:"invoice",reference})),
            approval("Check the seller’s hosted payment evidence.","Verify payment",()=>({
              action:"reconcile-checkout",reference,approved:true,
            })));
        }
      }
      if(["stripe","paypal","onlinepay"].includes(o.checkout?.provider) && o.checkout.mode==="live" &&
        ["settled","refunded","captured"].includes(o.checkout.state) && o.checkout.paymentId){
        const statement=field("Existing bank statement ID");
        details.append(disclosure("Match existing bank evidence",
          note("Use only an existing bank record for this payment. This does not create a deposit."),statement,
          approval("I verified the bank entry belongs to this seller and payment.","Match bank evidence",()=>({
            action:"match-bank-evidence",reference,approved:true,paymentId:o.checkout.paymentId,
            sellerAbn:o.checkout.binding.seller.abn,statementId:value(statement).trim(),
          }))));
      }
      if(!o.reversed && !o.paid && currency==="AUD" && !["stripe","paypal","onlinepay"].includes(o.checkout?.provider)){
        const statement=field("Bank statement ID"),money=field("Amount received (AUD)"),date=field("Settlement date",{type:"date"});
        details.append(disclosure("Confirm settlement",statement,money,date,
          approval("I matched this deposit to the invoice in the bank statement.","Confirm deposit",()=>({
            action:"confirm",reference,statementId:value(statement).trim(),amountAud:value(money).trim(),date:value(date),approved:true,
          }))));
      }
      if(o.paid&&!o.reversed && !["stripe","paypal","onlinepay"].includes(o.checkout?.provider)){
        const reason=field("Reason for reversal");
        details.append(disclosure("Record reversal",note("This revokes access to the file. No funds move."),reason,
          approval("I verified the reversal in the bank statement.","Record reversal",()=>({
            action:"reverse",reference,reason:value(reason).trim(),approved:true,
          }))));
      }
      if(o.paid && o.transmittedAt && !o.reversed && !o.review){
        if(o.costComponents?.entries?.length)details.append(disclosure("Acquisition and payment fee evidence",
          ...o.costComponents.entries.map(entry=>note(entry.category+" · "+amount(entry.cents)+" · "+entry.sourceId+" · "+entry.evidence))));
        if(o.ownerLabor?.length)details.append(disclosure("Owner time evidence",
          ...o.ownerLabor.map(entry=>note(entry.minutes+" min · "+amount(entry.costCents)+" labor cost · "+entry.sourceId+" · "+entry.evidence))));
        if(!(o.recordedAcceptance && o.costCents!=null)){
          if(o.costCents==null){
            const total=field("Delivery cash cost (AUD)"),evidence=field("Delivery cost evidence reference");
            details.append(disclosure("Record delivery cash cost",total,evidence,approval("I verified the direct delivery cash cost only. Acquisition, payment fees and Owner labor are recorded separately.","Save delivery cost",()=>{
          const dollars=value(total).trim();
          return {action:"cost",reference,cents:/^\d+(\.\d{1,2})?$/.test(dollars)?Math.round(Number(dollars)*100):NaN,
            evidence:value(evidence).trim(),approved:true};
            })));
          }
          for(const category of ["acquisition","fee"]){
            if(o.costComponents?.[category+"Recorded"])continue;
            const cents=field(category==="fee"?"Payment fee (AUD)":"Acquisition cost (AUD)"),source=field(category+" evidence source ID"),proof=field(category+" evidence");
            details.append(disclosure(category==="fee"?"Record payment fee":"Record acquisition cost",cents,source,proof,
              approval("I checked the source and exact "+category+" amount. Enter 0 only when the source confirms no cost.","Save "+category+" evidence",()=>{
                const dollars=value(cents).trim();
                return {action:"cost-component",reference,category,cents:/^\d+(\.\d{1,2})?$/.test(dollars)?Math.round(Number(dollars)*100):NaN,
                  sourceId:value(source).trim(),evidence:value(proof).trim(),approved:true};
              })));
          }
          if(!o.ownerLabor?.length){
            const minutes=field("Owner labor minutes"),hourly=field("Owner labor rate (AUD per hour)"),source=field("Owner labor evidence source ID"),proof=field("Owner labor evidence");
            details.append(disclosure("Record Owner labor",minutes,hourly,source,proof,
              approval("I recorded actual Owner time and its agreed rate. Enter 0 for both only when no Owner time was used.","Save Owner labor",()=>{
                const rate=value(hourly).trim();
                return {action:"owner-labor",reference,minutes:/^\d+$/.test(value(minutes).trim())?Number(value(minutes).trim()):NaN,
                  hourlyCents:/^\d+(\.\d{1,2})?$/.test(rate)?Math.round(Number(rate)*100):NaN,
                  sourceId:value(source).trim(),evidence:value(proof).trim(),approved:true};
              })));
          }
        }
        if(o.costCents!=null && o.costComponents?.acquisitionRecorded && o.costComponents?.feeRecorded && o.ownerLabor?.length && !o.accepted && !o.buyerAcceptance && !o.recordedAcceptance){
          const proof=field("Buyer confirmation reference");
          details.append(disclosure("Confirm acceptance",proof,
            approval("The buyer confirmed the delivered work meets the agreed scope.","Record acceptance",()=>({
              action:"accept",reference,evidence:value(proof).trim(),approved:true,
            }))));
        }
      }else if(o.paid && !o.reversed && !o.review) details.append(note("Record delivery cash cost, acquisition, payment fee and Owner labor after delivery transmission is confirmed."));
      orders.lastElementChild.append(item);
    }
    body.append(requests,orders);
    return body;
  }
  return panel;
}

function decisionPanel(){
  const content=stack(note("Open to load the latest dated decision report.")),message=note("");
  message.setAttribute("role","status");
  const panel=disclosure("Chief decision reports",content,message);
  const usd=n=>n==null?"Unknown":"US$"+(n/100).toLocaleString("en-US",{minimumFractionDigits:2});
  const date=n=>n==null?"Unknown":new Date(n).toLocaleString();
  let loading=false;
  function correctionEvidenceForm(corrective,kind){
    const form=document.createElement("form");
    const source=field(kind==="cost"?"Cost source reference":"Owner work log reference"),
      occurred=field("When this occurred (local time)",{type:"datetime-local",
        value:new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16)}),
      evidence=field(kind==="cost"?"What the source confirms":"What work the time covers",{type:"textarea"});
    const sourceInput=source.querySelector("input"),occurredInput=occurred.querySelector("input"),evidenceInput=evidence.querySelector("textarea");
    sourceInput.required=true;sourceInput.maxLength=160;
    evidenceInput.required=true;evidenceInput.maxLength=1200;
    const amount=kind==="cost"?field("Actual amount in source currency minor units",{type:"number",value:"0"}):
      field("Actual Owner minutes",{type:"number",value:"0"});
    const amountInput=amount.querySelector("input");
    amountInput.min="0";amountInput.max=kind==="cost"?"1000000000000":"1440";amountInput.step="1";amountInput.required=true;
    const currency=kind==="cost"?field("Source currency (ISO 4217)",{value:"AUD",
      hint:"USD is converted only with the saved trial rate. Other currencies stay unconverted."}):null;
    if(currency){const input=currency.querySelector("input");input.required=true;input.maxLength=3;}
    const submit=document.createElement("button");
    submit.type="submit";submit.className=primary;
    submit.textContent=kind==="cost"?"Record actual cost":"Record actual Owner time";
    form.append(source,occurred,amount,...(currency?[currency]:[]),evidence,submit);
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      const occurredAt=new Date(occurredInput.value).getTime();
      const value={businessId:corrective.businessId,trialId:corrective.trialId,correctionId:corrective.id,kind,
        sourceId:sourceInput.value.trim(),occurredAt,evidence:evidenceInput.value.trim(),
        ...(kind==="cost"?{amountMinor:Number(amountInput.value),currency:currency.querySelector("input").value.trim().toUpperCase()}
          :{minutes:Number(amountInput.value)})};
      submit.disabled=true;
      try{
        await get(api+"/corrective-evidence",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
          headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});
        message.textContent="Source record saved. Its completeness status is now pending a separate Owner attestation.";
        await load();
      }catch(error){message.textContent=error.message||"Correction evidence could not be saved.";}
      finally{submit.disabled=false;}
    });
    return form;
  }
  function correctionAttestationForm(corrective,kind){
    const form=document.createElement("form"),status=document.createElement("input");
    status.type="checkbox";
    const label=document.createElement("label");
    label.className="ar-row ar-choice";
    label.append(status,document.createTextNode(kind==="cost"
      ?"I checked every actual cost source for this correction."
      :"I recorded all Owner effort spent on this correction."));
    const submit=document.createElement("button");
    submit.type="submit";submit.className=primary;submit.textContent="Save completeness status";
    form.append(label,submit);
    form.addEventListener("submit",async event=>{
      event.preventDefault();submit.disabled=true;
      try{
        await get(api+"/corrective-evidence",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
          headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"attest",businessId:corrective.businessId,
            trialId:corrective.trialId,correctionId:corrective.id,kind,complete:status.checked})});
        message.textContent=status.checked?"Owner completeness attestation saved.":"Owner completeness attestation cleared.";
        await load();
      }catch(error){message.textContent=error.message||"Completeness status could not be saved.";}
      finally{submit.disabled=false;}
    });
    return form;
  }
  async function load(){
    if(loading)return;
    loading=true;
    try{
      const {latest:r,history,channelTrials=[]}=await get(api+"/decisions");
      if(!r){content.replaceChildren(note("No commercial decision report has been recorded."));return;}
      content.replaceChildren(note("Observed · "+date(r.at)),
        ...r.warnings.map(w=>note("Warning · "+w)),
        note("Net receipts · "+usd(r.netCents)+" · Refunds · "+usd(r.refundCents)+" · Reversals · "+usd(r.reversedCents)),
        note("Target · "+usd(r.targetCents)+" · Gap · "+usd(r.gapCents)+" · Deadline · "+date(r.deadline)),
        note("Time remaining · "+Math.ceil(r.remainingMs/3600000)+" hours · Required daily pace · "+usd(r.requiredDailyCents)),
        note("Fulfilment backlog · "+(r.backlog??"Unknown")+" · Credible accepted quotes awaiting payment · "+r.credibleBuys),
        note("Accepted USD pipeline ceiling · "+usd(r.pipelineCents)),
        note("Bank balance · "+usd(r.bank?.balanceCents)+" · Statement · "+date(r.bank?.at)),
        ...r.unknowns.map(u=>note(u)),
        disclosure("Repeatability and limits",note("Unconditional future receipts · "+usd(r.floor.unconditionalCents)),
          note("Observed minimum per day · "+usd(r.floor.observedDailyCents)+" across "+r.floor.observedDays+" full days"),
          note("Conditional projection · "+usd(r.floor.conditionalCents)+" · Ceiling · "+usd(r.floor.ceilingCents)),
          note(r.floor.uncertainty),note(r.floor.counterexample)),
        ...r.missed.map(m=>note("Outstanding missed target · "+usd(m.targetCents)+" · "+date(m.deadline)+" · Current gap · "+usd(m.gapCents))),
        note("Strongest pivot · "+(r.strongestPivot?.action.test??"No attributed evidence")),
        note("Next Owner decision · "+(r.ownerDecision??"None recorded")),
        ...r.experiments.map(e=>{
          const corrective=e.corrective;
          const details=[note(e.test),note("Stop · "+e.stop),note("Prior outcome · "+(e.outcome?e.outcome.result:"Awaiting comparison"))];
          if(corrective){
            details.push(note("Correction · "+corrective.status+" · "+corrective.result),
              note("Exposure window · "+date(corrective.startedAt)+" to "+date(corrective.endsAt)),
              note("Full feedback window through · "+date(corrective.feedbackEndsAt)),
              note("Owner evidence recovery through · "+date(corrective.evidenceRecoveryEndsAt)),
              note("Cost source set · "+(corrective.costEvidenceComplete?"Owner attested complete":"Incomplete or awaiting attestation")),
              note("Owner effort source set · "+(corrective.effortEvidenceComplete?"Owner attested complete":"Incomplete or awaiting attestation")),
              note("Actual attributable cost · "+(corrective.actualCostCents===null
                ?corrective.costEvidenceComplete?"Unknown · source currency has no frozen conversion":"Unknown · Owner source records incomplete"
                :"A$"+(corrective.actualCostCents/100).toFixed(2))),
              note("Actual Owner effort · "+(corrective.actualEffortMinutes===null
                ?corrective.effortEvidenceComplete?"Unknown · complete evidence could not be totalled":"Unknown · Owner time records incomplete"
                :corrective.actualEffortMinutes+" minutes")),
              ...(corrective.usdRateCents===null?[]:[note("Frozen FX · AUD "+(corrective.usdRateCents/100).toFixed(2)+" per USD 1 · "+corrective.fxEvidence)]));
            if(!corrective.baselineWindowVerified)
              details.push(note("Actual cost and Owner time can be recorded now; this decision stays inconclusive until its equal-duration baseline is verified."));
            if(corrective.variable && corrective.status!=="held"){
              details.push(note("Source rows are immutable. Adding a source clears that kind’s completeness attestation until you save it again."),
                disclosure("Record correction cost",correctionEvidenceForm(corrective,"cost")),
                disclosure("Attest cost source set",correctionAttestationForm(corrective,"cost")),
                disclosure("Record Owner effort",correctionEvidenceForm(corrective,"effort")),
                disclosure("Attest Owner effort",correctionAttestationForm(corrective,"effort")));
            }
          }
          return disclosure(e.businessId+" · "+e.variable,...details);
        }),
        ...channelTrials.slice(0,10).map(t=>note("Channel test · "+t.businessId+" · "+t.sourceId+" · "+date(t.at))),
        disclosure("Report history",...history.map(h=>note(date(h.at)+" · "+(h.warnings.join(" ")||"Scheduled review")))),
        button("Refresh decision reports",load));
    }catch{content.replaceChildren(note("Decision reports unavailable."),button("Try again",load));}
    finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open)void load();});
  return panel;
}

export function operationPanel(){
  const root=el("div","","Checking commercial setup…");
  const message=el("p","ws-meta");
  message.setAttribute("role","alert");
  let busy=false;
  async function read(command){
    if(busy)return;
    busy=true;
    root.inert=true;
    try{
      const s=await get(api,command?{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}:undefined);
      message.textContent="";
      render(s);
      if(command)window.dispatchEvent(new CustomEvent("commercial-update",{detail:s}));
    }catch(e){
      message.textContent=e.message;
      if(!root.childElementCount)root.replaceChildren(button("Refresh",()=>read()));
    }finally{busy=false;root.inert=false;}
  }
  function render(s){
    const {progress:p,report:r}=s;
    const checks=[...s.blockers,...s.channels];
    const current=s.running?(checks.length||r?.error||r?.chief?.status==="blocked"||r?.teams?.blocked?.length?"Needs attention":"Enabled"):s.enabled?"Blocked":s.launch?"Stopped":"Setup";
    const body=stack(status(current,"neutral"),note("The Chief reviews sales and coordinates funded teams while this server runs. Existing model limits and purchase, message and payment approvals apply."));
    body.append(portfolioScoreboard(),decisionPanel(),servicePanel(s.commercialClock?.launch),subscriptionPanel(),offerValidationPanel(s.offerDecisions),...commercialProofPanels());
    if(s.readiness){
      const labels={seller:"Legal seller",receiving:"Receiving route",delivery:"Delivery",acquisition:"Acquisition authority"};
      const prompts={
        seller:"Reference the dated evidence that you may sell for this legal entity.",
        receiving:"Reference your check that this account can receive business payments. A saved account alone is insufficient.",
        delivery:"Reference the checked scope, inputs and delivery capacity for the approved services.",
        acquisition:"Reference the permission and provider eligibility for this acquisition channel."
      };
      body.append(disclosure("Commercial readiness · "+(s.readiness.ready?"Verified":"Review required"),
        note("Owner evidence expires after seven days. These records do not establish customer consent or settled payments."),
        ...s.readiness.items.map(item=>{
          const details=[note(item.scope+" · "+item.status),note(item.reason)];
          if(item.evidence)details.push(note("Owner evidence · "+item.evidence.source+" · "+
            new Date(item.evidence.observedAt).toLocaleString()+" · Expires "+new Date(item.evidence.expiresAt).toLocaleString()));
          if(item.status==="configured" || item.status==="verified"){
            const source=field("Evidence reference",{hint:prompts[item.id],placeholder:"Describe the check or reference its record"});
            let confirmed=false;
            const save=button("Record Owner evidence",()=>read({action:"readiness-confirm",id:item.id,
              source:source.querySelector("input").value.trim(),confirmed,confirmation:item.confirmation}));
            save.disabled=true;
            const check=toggle("I checked this evidence for the current scope.",false,on=>{
              confirmed=on;save.disabled=!on;
            });
            details.push(source,check,save);
          }
          return disclosure(labels[item.id]+" · "+item.status,...details);
        })));
    }
    const commercialClock=s.commercialClock;
    if(commercialClock){
      const usd=value=>"US$"+(value/100).toLocaleString("en-US");
      const utc=value=>new Date(value).toISOString().replace("T"," ").replace(/\.\d{3}Z$/," UTC");
      body.append(stack(el("h3","","Commercial launch targets"),
        note(commercialClock.launch===null?"Fleet launch has not been recorded. It starts when an authorised launch has a ready seller, receiving path, delivery and acquisition channel.":
          "Historical fleet launch · "+utc(commercialClock.launch)+" · Current order readiness may change."),
        ...commercialClock.milestones.map(m=>note("Day "+m.days+" · "+usd(m.targetCents)+" · "+
          (m.deadline===null?"Awaiting launch":utc(m.deadline)+" · "+m.state)))));
    }
    if(s.launch){
      body.append(note(p.available?"Revenue "+amount(p.revenueCents)+" · Profit "+amount(p.profitCents)+" · Owner received "+amount(p.paidCents):"Financial records unavailable."));
      body.append(businesses(s.ventures),finderPanel());
      if(p.available){
        const goals=disclosure("Owner goals",...p.clock.milestones.map(m=>note(amount(m.targetCents)+" · "+new Date(m.deadline).toLocaleDateString()+" · "+
          (m.gapAtDeadlineCents?"Missed by "+amount(m.gapAtDeadlineCents):m.remainingCents?amount(m.remainingCents)+" left":"Met"))),
          note("Profit target "+amount(p.profitTargetCents)+" by "+new Date(p.profitDeadline).toLocaleDateString()));
        body.append(goals);
        if(p.payableCents>0)body.append(receipt(p.payableCents));
      }
      if(s.lastCheck)body.append(note("Last review "+new Date(s.lastCheck).toLocaleString()+" · "+(r?.error||r?.chief?.reason||"Check Jobs.")));
      if(r?.judge)body.append(disclosure("Judge",note(r.judge.reason)));
      if(s.running && !checks.length)body.append(disclosure("Buyer page",
        note("Includes your sales email and approved offer. Downloading does not publish it."),
        button("Download offer",async()=>{
          try{
            const {html}=await get(api,{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"offer"})});
            const url=URL.createObjectURL(new Blob([html],{type:"text/html"}));
            const a=link("Download",url);a.download="mako-services.html";a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
          }catch(e){message.textContent=e.message;}
        })));
      if(s.teams.length)body.append(disclosure("Teams",...s.teams.map(t=>note("Manager · "+t.managerId+" · "+(t.agentIds.join(", ")||"No specialists")+" · "+
        (r?.teams?.teams.find(a=>a.businessId===t.businessId)?.stage||"Waiting")))));
    }
    if(checks.length)body.append(...checks.map(note));
    if(s.changed)body.append(note("The receiving account or model limits changed. Stop and review before restarting."));
    if(s.enabled){
      body.append(button("Stop commercial reviews",()=>read({action:"stop",revision:s.revision})),
        note("Existing sales connections and jobs have separate controls. Use fleet pause to stop all new dispatch."));
    }else if(!checks.length && s.readiness?.ready){
      const start=button(s.launch?"Resume commercial reviews":"Launch commercial reviews",()=>read({action:"start",confirmed:true,revision:s.revision,confirmation:s.confirmation}),primary);
      start.disabled=true;
      body.append(note("Chief API limit · US$"+(s.limits.monthlyLimitNanos/1e9).toFixed(2)+" per month. Each funded Worker keeps its own approved cap."),
        toggle("I’m authorised to operate for this seller. Required guardian and provider permissions are in place. The account can receive business payments and we can deliver the service.",false,yes=>{start.disabled=!yes;}),
        start);
    }
    body.append(el("div","ws-actions",link("Sales","/work?view=sales"),link("Finance","/finance"),link("Jobs","/jobs"),button("Refresh",()=>read())));
    root.replaceChildren(body);
  }
  function receipt(payable){
    const invoice=field("Invoice reference"),proof=field("Separate statement ID"),value=field("Received (AUD)");
    const input=label=>label.querySelector("input").value.trim();
    const confirm=button("Record receipt",()=>{
      const dollars=input(value);
      if(!/^\d{1,10}(\.\d{1,2})?$/.test(dollars)||Number(dollars)<=0||Math.round(Number(dollars)*100)>payable){
        message.textContent="Check the amount available.";return;
      }
      void read({action:"receipt",reference:input(invoice),statementId:input(proof),cents:Math.round(Number(dollars)*100),confirmed:true});
    });
    confirm.disabled=true;
    return disclosure("Confirm Owner receipt",note("Up to "+amount(payable)+" eligible. This records a direct receipt and moves no funds."),
      invoice,proof,value,toggle("I verified access to these earnings separately from the customer deposit.",false,on=>{confirm.disabled=!on;}),confirm);
  }
  void read();
  return stack(root,message);
}
