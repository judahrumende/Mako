import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
const api="/api/commercial-operation/offer-decisions";

export function offerValidationPanel(initial){
  const rows=stack(), message=note("");
  message.setAttribute("role","status");
  let offset=0,scope,loading=false;
  const prev=button("Previous",()=>load(Math.max(0,offset-20),scope));
  const next=button("Next",()=>load(offset+20,scope));
  const all=button("All decisions",()=>load(0,undefined));
  const panel=disclosure("Offer validation",note("A test decision permits private validation only. Team funding and delivery retain their existing approvals."),
    message,rows,el("div","ws-actions",prev,next,all));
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
