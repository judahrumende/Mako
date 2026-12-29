import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
export function publicRequestPanel(businessId,data){
  const records=data?.records??[],services=data?.services??[];
  const fields=stack(),message=note("");
  message.setAttribute("role","status");
  const values={};
  function field(label,key,placeholder="",type="text"){
    const input=document.createElement("input");
    input.type=type;
    input.placeholder=placeholder;
    input.maxLength=1000;
    values[key]=input;
    fields.append(el("label","ar-stack",label,input));
    return input;
  }
  const service=document.createElement("select");
  service.setAttribute("aria-label","Approved service");
  for(const id of services){
    const option=document.createElement("option");option.value=id;option.textContent=id;service.append(option);
  }
  fields.append(el("label","ar-stack","Approved service",service));
  field("Public request URL","url","https://");
  field("Buyer organisation URL","organizationUrl","https://");
  field("Buying window identifier","window","Public request reference or unique window");
  field("Request excerpt","text","Explicit request and scope");
  field("Deadline in UTC","deadline","2026-12-31T17:00:00Z");
  field("Permitted use and supporting reference","permission","Source terms or permission reference");
  const status=document.createElement("select");
  status.setAttribute("aria-label","Request status");
  for(const id of ["open","withdrawn"]){
    const option=document.createElement("option");option.value=id;option.textContent=id;status.append(option);
  }
  fields.append(el("label","ar-stack","Request status",status));
  let confirmed=false;
  const save=button("Import public request",async()=>{
    if(!confirmed || !services.length)return;
    save.disabled=true;
    try{
      const input=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.value.trim()]));
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({...input,businessId,serviceId:service.value,
          status:status.value,observedAt:Date.now(),confirmed:true,action:"finder-public-request"})});
      message.textContent="Observation saved · "+result.disposition+". Refresh handoffs to see the schedule.";
      confirmed=false;
      check.querySelector("input").checked=false;
    }catch{message.textContent="Import unavailable. Check the source, deadline, permission and Business.";}
    finally{save.disabled=!confirmed || !services.length;}
  });
  save.disabled=true;
  const check=toggle("I confirm this public source permits this Business to retain and use the excerpt for research.",false,on=>{
    confirmed=on;save.disabled=!on || !services.length;
  });
  fields.append(check,save,message);
  const history=stack();
  if(!records.length)history.append(note("No public request snapshots imported."));
  for(const r of records){
    const channels={"direct-message":"Direct messages","public-reply":"Public replies",email:"Email",phone:"Phone",platform:"Platform messages"};
    for(const block of r.channelRestrictions??[]){
      history.append(note(channels[block.channel]+(block.status==="prohibited"?" prohibited.":" held for verification.")));
    }
    const contact=r.restriction?r.restriction.label+". "+r.restriction.nextAction+".":"No contact permission from this source.";
    history.append(note((r.recommendation?"Recommendation request · ":"")+contact),note(r.text),note((r.displaySource??"[source unavailable]")+" · "+r.disposition+" · Observed "+new Date(r.observedAt).toISOString()+
      " · Deadline "+new Date(r.deadline).toISOString()+" · Use "+r.permission),
      button("Update this window",()=>{
        for(const key of ["url","organizationUrl","window"])values[key].value="";
        values.url.value=r.source.split("#")[0];
        values.organizationUrl.value="https://"+r.identity.slice(4);
        values.window.value=r.windowId;
        values.text.value=r.text;
        values.deadline.value=new Date(r.deadline).toISOString();
        values.permission.value=r.permission;
        service.value=r.serviceId;
        status.value="withdrawn";
        confirmed=false;check.querySelector("input").checked=false;save.disabled=true;
        message.textContent="Review the current public status and confirm before saving.";
      }));
  }
  return disclosure("Public buying requests",note("Import a dated request from the buyer’s public site or AusTender, with its deadline and permitted use. This creates research evidence only. No contact authority is granted."),fields,history);
}
