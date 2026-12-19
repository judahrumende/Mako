import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
export function referralPanel(businessId,data){
  const fields=stack(),history=stack(),message=note("");
  message.setAttribute("role","status");
  const services=data?.services??[],grants=data?.grants??[];
  function field(label,placeholder=""){
    const input=document.createElement("input");
    input.placeholder=placeholder;
    input.maxLength=1000;
    fields.append(el("label","ar-stack",label,input));
    return input;
  }
  async function post(action,values){
    try{
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action,businessId,confirmed:true,...values})});
      message.textContent="Saved · "+Object.entries(result).map(([k,v])=>v+" "+k).join(" · ")+". Refresh handoffs to update the list.";
      return true;
    }catch{message.textContent="Action unavailable. Check the partner, approved purpose and permission.";return false;}
  }
  const purpose=document.createElement("select");
  purpose.setAttribute("aria-label","Approved purpose");
  for(const s of services){const o=document.createElement("option");o.value=s;o.textContent=s;purpose.append(o);}
  fields.append(el("label","ar-stack","Approved purpose",purpose));
  const partner=field("Partner ID","Stable partner identifier");
  const name=field("Partner name","Partner organisation");
  const url=field("Partner introduction source","https://partner.example/introductions");
  const permission=field("Permission reference","Agreement permitting introduction research");
  let authorized=false;
  const authorize=button("Authorize partner",async()=>{
    if(!authorized)return;
    if(await post("finder-referral-authorize",{partnerId:partner.value.trim(),partnerName:name.value.trim(),
      sourceUrl:url.value.trim(),purpose:purpose.value,permission:permission.value.trim()})){
      authorized=false;authCheck.querySelector("input").checked=false;authorize.disabled=true;
    }
  });
  authorize.disabled=true;
  const authCheck=toggle("I confirm this partner permits this Business to review introductions for this purpose.",false,on=>{
    authorized=on;authorize.disabled=!on||!services.length;
  });
  for(const input of [purpose,partner,name,url,permission])input.addEventListener("input",()=>{
    authorized=false;authCheck.querySelector("input").checked=false;authorize.disabled=true;
  });
  fields.append(authCheck,authorize);
  const active=grants.filter(g=>g.enabled && services.includes(g.purpose));
  const select=document.createElement("select");
  select.setAttribute("aria-label","Authorized partner and purpose");
  for(const [i,g] of active.entries()){
    const o=document.createElement("option");o.value=String(i);o.textContent=g.partnerName+" · "+g.purpose;select.append(o);
  }
  fields.append(el("label","ar-stack","Authorized partner and purpose",select));
  const record=field("Introduction ID","Stable ID from the partner");
  const identity=field("Buyer organisation domain","domain:buyer.example");
  const need=field("Introduction evidence","Buyer requested CSV cleanup");
  const status=document.createElement("select");
  status.setAttribute("aria-label","Introduction status");
  for(const s of ["introduced","withdrawn"]){const o=document.createElement("option");o.value=s;o.textContent=s;status.append(o);}
  fields.append(el("label","ar-stack","Introduction status",status));
  let confirmed=false;
  const save=button("Record introduction",async()=>{
    const g=active[Number(select.value)];
    if(!confirmed||!g)return;
    if(await post("finder-referral-import",{partnerId:g.partnerId,purpose:g.purpose,records:[{
      recordId:record.value.trim(),partnerId:g.partnerId,purpose:g.purpose,identity:identity.value.trim(),
      need:need.value.trim(),status:status.value,observedAt:Date.now()}]})){
      confirmed=false;check.querySelector("input").checked=false;save.disabled=true;
    }
  });
  save.disabled=true;
  const check=toggle("I verified this introduction and its current status with the authorised partner.",false,on=>{
    confirmed=on;save.disabled=!on||!active.length;
  });
  for(const input of [select,record,identity,need,status])input.addEventListener("input",()=>{
    confirmed=false;check.querySelector("input").checked=false;save.disabled=true;
  });
  fields.append(check,save,message);
  for(const g of grants){
    history.append(note(g.partnerName+" · "+g.purpose+" · "+(g.enabled?"Authorized":"Revoked")+" · "+g.permission+" · "+g.sourceUrl));
    if(g.enabled)history.append(button("Revoke "+g.partnerName+" · "+g.purpose,async()=>{
      if(window.confirm("Remove this partner permission? Existing introductions will be withdrawn."))
        await post("finder-referral-revoke",{partnerId:g.partnerId,purpose:g.purpose});
    }));
  }
  for(const r of data?.records??[]){
    history.append(note(r.identity+" · "+r.source+" · "+r.currentDisposition+" · Observed "+
      new Date(r.observedAt).toISOString()+" · Use "+r.permission+" · "+r.need+" · Read cost 0 cents"),
      button("Review introduction",()=>{
        const index=active.findIndex(g=>g.partnerId===r.partnerId&&g.purpose===r.purpose);
        if(index<0){message.textContent="Partner permission is no longer active.";return;}
        select.value=String(index);record.value=r.recordId;identity.value=r.identity;need.value=r.need;
        status.value="withdrawn";confirmed=false;check.querySelector("input").checked=false;save.disabled=true;
        message.textContent="Verify the current status before recording an update.";
        record.focus();
      }));
  }
  if(!grants.length)history.append(note("No partner permissions recorded."));
  return disclosure("Partner introductions",note("Authorize a partner for an approved purpose, then record verified introductions. Evidence grants no contact authority."),fields,history);
}
