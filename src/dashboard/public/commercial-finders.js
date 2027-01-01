import { marketplacePanel } from "./commercial-marketplace.js";
import { referralPanel } from "./commercial-referrals.js";
import { signalPanel } from "./commercial-signals.js";
import { introductionPanel } from "./commercial-introductions.js";
import { tenderPanel } from "./commercial-tenders.js";
import { directoryPanel } from "./commercial-directory.js";
import { publicRequestPanel } from "./commercial-public-requests.js";
import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle,field} from "./workspace-library.js";

const api="/api/commercial-operation";
const note=text=>el("p","ws-meta",text);
function acquisitionView(a){
  if(!a)return note("Acquisition measurements unavailable.");
  const n=v=>v===null||v===undefined?"Unknown":Number(v.toFixed(2)).toLocaleString();
  const sourceCount=v=>v===null||v===undefined?"Unattributed":n(v);
  const view=stack();
  view.append(note("UTC acquisition · observed "+(a.observationDayUTC??"day unknown")+" · "+n(a.distinctRelevant)+" / "+n(a.target)+" new relevant buyers"),
    note("Raw "+n(a.raw)+" · Duplicates "+n(a.duplicates)+" · Irrelevant "+n(a.irrelevant)+" · Renewed intent "+n(a.renewed)),
    note("Currently qualified "+n(a.qualified)+" · Contactable "+n(a.contactable)+" · Contacted "+n(a.contacted)+" · Paying "+n(a.paying)),
    note("Actual "+n(a.actualPerHour)+"/hour · Target "+n(a.targetPerHour)+"/hour · "+n(a.hoursRemaining)+" hours left · Gap "+n(a.shortfall)));
  if(a.ambiguousRelevant) view.append(note("Source attribution unavailable for "+n(a.ambiguousRelevant)+" same-time first-relevant match(es)."));
  if(a.sourceQualificationUnknown) view.append(note("Source qualification attribution unknown for "+n(a.sourceQualificationUnknown)+" first-relevant buyer(s)."));
  if(a.expectedShortfall!==undefined){
    view.append(note("Estimated shortfall "+n(a.expectedShortfall)+" · Limiting source "+(a.limitingSource??"No eligible source")),
      note("Alternatives: "+a.alternatives.join(" · ")));
    for(const s of a.sources)view.append(note(s.id+" · Observed "+(s.observationDayUTC??a.observationDayUTC??"UTC day unknown")+
      " · First relevant "+n(s.yieldPerPage)+" / completed page · Qualified "+sourceCount(s.qualified)+" · Contactable "+sourceCount(s.contactable)+
      " · Remaining candidates "+n(s.remaining)+" · Available pages "+n(s.usablePages)+
      " · Cost "+n(s.costTodayCents)+" / "+n(s.limitCents)+" cents; currency not recorded · Estimated new "+n(s.estimatedNew)+(s.reason?" · "+s.reason:"")));
  }
  return view;
}

export function finderPanel() {
  const rows=stack(),summary=stack(),message=note("");
  message.setAttribute("role","status");
  let offset=0,busy=false;
  const previous=button("Previous",()=>load(Math.max(0,offset-20)));
  const next=button("Next",()=>load(offset+20));
  const panel=disclosure("Customer Finders",note("Each operating Team has one discovery role. Finder evidence cannot send messages or authorise spending."),
    summary,rows,message,el("div","ws-actions",previous,next,button("Refresh",()=>load(offset))));
  panel.addEventListener("toggle",()=>{if(panel.open&&!rows.childElementCount)void load(0);});
  async function load(start) {
    if(busy)return;
    busy=true;
    try {
      const data=await get(api+"/finders?offset="+start);
      offset=start;
      summary.replaceChildren(acquisitionView(data.acquisition));
      rows.replaceChildren(...data.items.map(row));
      message.textContent=data.total ? (start+1)+"–"+Math.min(start+20,data.total)+" of "+data.total : "No operating Teams.";
      previous.disabled=start===0;
      next.disabled=start+20>=data.total;
    } catch { message.textContent="Finder records unavailable. Refresh to retry."; }
    finally {busy=false;}
  }
  function row(f) {
    if(!f.id)return note(f.businessId+" · Unprovisioned");
    const evidence=stack(),binding=stack();
    const inspect=button("Review handoffs",async()=>{
      try {
        const data=await get(api+"/finders?businessId="+encodeURIComponent(f.businessId));
        evidence.replaceChildren(...data.prospects.map(p=>note(p.identity+" · "+(p.qualification?p.qualification.state+" ("+p.qualification.score+") · "+p.qualification.reasons.join(" · ")+" · ":"")+
          (p.firstSeenAt?"First seen "+new Date(p.firstSeenAt).toISOString()+" · ":"")+(p.observedAt?"Observed "+new Date(p.observedAt).toISOString()+" · ":"")+(p.costCents!==undefined?"Cost "+p.costCents+" cents · ":"")+p.source+" · "+p.fit+" · "+p.need+" · Contact "+p.contact+(p.disposition?" · "+p.disposition:"")+(p.deadline?" · Deadline "+new Date(p.deadline).toISOString():"")+(p.permission?" · Use "+p.permission:""))));
        if(!data.prospects.length)evidence.append(note("No handoffs recorded."));
        if(data.history?.length){
          const history=disclosure("Source observation history");
          for(const p of data.history)history.append(note(p.identity+" · "+p.source+" · "+
            new Date(p.observedAt).toISOString()+" · "+p.need+(p.disposition?" · "+p.disposition:"")));
          evidence.append(history);
        }
        evidence.prepend(acquisitionView(data.acquisition));
        for(const lesson of data.deliveryLessons??[]){
          const review=disclosure("Delivery guidance v"+lesson.version+" · "+lesson.status,
            note(lesson.evidence.correctedProcedure),note(lesson.evidence.observedResult),
            note(lesson.evidence.counterexample));
          const decide=async decision=>{
            if(!window.confirm("Confirm this scoped delivery guidance review?"))return;
            try{
              await get(api,{method:"POST",mode:"cors",referrerPolicy:"same-origin",
                headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"delivery-lesson-review",
                  businessId:f.businessId,version:lesson.version,decision,confirmed:true})});
              message.textContent="Guidance review saved. Review handoffs to refresh.";
            }catch{message.textContent="Guidance review unavailable. Refresh and retry.";}
          };
          if(lesson.status==="candidate")review.append(button("Promote guidance",()=>decide("promote")),button("Reject guidance",()=>decide("reject")));
          if(lesson.status==="active")review.append(button("Retire guidance",()=>decide("rollback")));
          evidence.append(review);
        }
        const sourceBinding=data.recordedRequests;
        binding.replaceChildren(signalPanel(f.businessId,data.signals),introductionPanel(f.businessId,data.introductions),publicRequestPanel(f.businessId,data.publicRequests),directoryPanel(f.businessId,data.directory),tenderPanel(f.businessId,data.tenders),marketplacePanel(f.businessId,data.marketplace),referralPanel(f.businessId,data.referrals));
        if(sourceBinding?.binding){
          binding.append(note("Recorded request trial "+sourceBinding.binding.trialId+" · "+sourceBinding.binding.serviceId),
            button("Remove binding",async()=>{
              const confirmed=window.confirm("Remove this Business's access to the recorded trial?");
              if(confirmed)await sourceAction("finder-source-unbind");
            }));
        }else if(sourceBinding?.choices?.length){
          const choiceField=field("Approved service trial",{options:sourceBinding.choices.map(choice=>String(choice.id))});
          const select=choiceField.querySelector("select");
          for(const option of select.options){
            const choice=sourceBinding.choices.find(c=>String(c.id)===option.value);
            option.textContent="Trial "+choice.id+" · "+choice.serviceId;
          }
          binding.append(note("Bind one approved trial to this Business for public request evidence."),choiceField,
            button("Bind trial",async()=>{
              if(window.confirm("Allow this Business to read public requests recorded for the selected trial?"))
                await sourceAction("finder-source-bind",Number(select.value));
            }));
        }else binding.append(note("No unbound approved service trials are available."));
        const sources=data.schedule?.sources??[];
        evidence.append(note("Source schedules"));
        if(!sources.length)evidence.append(note("No evaluated sources registered."));
        for(const s of sources){
          const next=s.nextRun===null?"Not scheduled":new Date(s.nextRun).toISOString();
          evidence.append(note(s.id+" · "+s.state+" · "+s.pagesToday+" / "+(s.allowance??"unknown")+" pages today · "+
            s.costTodayCents+" / "+(s.costLimitCents??"unknown")+" cents reserved · Cursor "+(s.cursor??"start")+" · Next "+next+
            (s.reason?" · "+s.reason:"")));
        }
      }catch { evidence.replaceChildren(note("Handoffs unavailable.")); }
    });
    async function sourceAction(action,trialId){
      try{
        await get(api,{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action,businessId:f.businessId,trialId,confirmed:true})});
        evidence.replaceChildren(note("Source binding saved. Review handoffs to refresh."));
        binding.replaceChildren();
      }catch{binding.replaceChildren(note("Binding unavailable. Review the current trial and retry."));}
    }
    const controls=stack();
    const pause=button(f.locallyPaused?"Resume Finder":"Pause Finder",()=>change("finder-pause",!f.locallyPaused));
    const replace=button("Replace Finder",()=>change("finder-replace"));
    pause.disabled=replace.disabled=true;
    controls.append(toggle("Confirm the selected role action",false,on=>{pause.disabled=replace.disabled=!on;}),
      el("div","ws-actions",pause,replace));
    async function change(action,paused) {
      if(busy)return;
      try {
        await get(api,{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({action,businessId:f.businessId,paused,confirmed:true})});
        await load(offset);
      }catch { message.textContent="Role action unavailable. Refresh before retrying."; }
    }
    return disclosure(f.businessId+" · "+f.status,note("Manager · "+f.managerId),note("Finder · "+f.id),inspect,evidence,binding,controls);
  }
  return panel;
}
