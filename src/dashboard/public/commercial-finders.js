import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";

const api="/api/commercial-operation";
const note=text=>el("p","ws-meta",text);

export function finderPanel() {
  const rows=stack(),message=note("");
  message.setAttribute("role","status");
  let offset=0,busy=false;
  const previous=button("Previous",()=>load(Math.max(0,offset-20)));
  const next=button("Next",()=>load(offset+20));
  const panel=disclosure("Customer Finders",note("Each operating Team has one discovery role. Finder evidence cannot send messages or authorise spending."),
    rows,message,el("div","ws-actions",previous,next,button("Refresh",()=>load(offset))));
  panel.addEventListener("toggle",()=>{if(panel.open&&!rows.childElementCount)void load(0);});
  async function load(start) {
    if(busy)return;
    busy=true;
    try {
      const data=await get(api+"/finders?offset="+start);
      offset=start;
      rows.replaceChildren(...data.items.map(row));
      message.textContent=data.total ? (start+1)+"–"+Math.min(start+20,data.total)+" of "+data.total : "No operating Teams.";
      previous.disabled=start===0;
      next.disabled=start+20>=data.total;
    } catch { message.textContent="Finder records unavailable. Refresh to retry."; }
    finally {busy=false;}
  }
  function row(f) {
    if(!f.id)return note(f.businessId+" · Unprovisioned");
    const evidence=stack();
    const inspect=button("Review handoffs",async()=>{
      try {
        const data=await get(api+"/finders?businessId="+encodeURIComponent(f.businessId));
        evidence.replaceChildren(...data.prospects.map(p=>note(p.identity+" · "+p.source+" · "+p.fit+" · "+p.need+" · Contact "+p.contact)));
        if(!data.prospects.length)evidence.append(note("No handoffs recorded."));
      }catch { evidence.replaceChildren(note("Handoffs unavailable.")); }
    });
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
    return disclosure(f.businessId+" · "+f.status,note("Manager · "+f.managerId),note("Finder · "+f.id),inspect,evidence,controls);
  }
  return panel;
}
