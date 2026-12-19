import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
export function marketplacePanel(businessId,data){
  const fields=stack(),message=note(""),values={};
  message.setAttribute("role","status");
  function field(label,key,placeholder=""){
    const input=document.createElement("input");
    input.placeholder=placeholder;
    input.maxLength=1000;
    values[key]=input;
    fields.append(el("label","ar-stack",label,input));
  }
  function select(label,options){
    const input=document.createElement("select");
    input.setAttribute("aria-label",label);
    for(const value of options){
      const option=document.createElement("option");option.value=value;option.textContent=value;input.append(option);
    }
    fields.append(el("label","ar-stack",label,input));
    return input;
  }
  const service=select("Approved service",data?.services??[]);
  field("Canonical Upwork job URL","url","https://www.upwork.com/jobs/~");
  field("Platform buyer identifier","buyerId","Identifier from authorised export");
  field("Buying window identifier","window","Job or request reference");
  field("Redacted request excerpt","text","Explicit buyer need");
  field("Deadline in UTC","deadline","2026-12-31T17:00:00Z");
  field("Export permission and supporting reference","permission","Approved read-only scope and retention permission");
  const listingType=select("Listing type",["buyer-request","seller-ad"]);
  const status=select("Listing status",["open","withdrawn"]);
  let confirmed=false;
  const save=button("Import platform observation",async()=>{
    if(!confirmed || !service.value)return;
    save.disabled=true;
    try{
      const input=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.value.trim()]));
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({...input,action:"finder-marketplace-import",
          businessId,platform:"upwork",response:"platform-only",serviceId:service.value,listingType:listingType.value,
          status:status.value,observedAt:Date.now(),confirmed:true})});
      message.textContent="Observation saved · "+result.disposition+". Refresh handoffs to see the schedule.";
      confirmed=false;check.querySelector("input").checked=false;
    }catch{message.textContent="Import unavailable. Check the export permission, listing, deadline and Business.";}
    finally{save.disabled=!confirmed || !service.value;}
  });
  save.disabled=true;
  const check=toggle("I confirm the platform authorised this Business to read and retain this export for research. Responses must stay on platform.",false,on=>{
    confirmed=on;save.disabled=!on || !service.value;
  });
  function reset(){confirmed=false;check.querySelector("input").checked=false;save.disabled=true;}
  for(const input of [...Object.values(values),service,listingType,status])input.addEventListener("input",reset);
  fields.append(check,save,message);
  const history=stack();
  for(const r of data?.records??[]){
    history.append(note("Upwork · "+r.source+" · "+r.listingType+" · "+r.status+" · "+r.disposition+
      " · Observed "+new Date(r.observedAt).toISOString()+" · Deadline "+new Date(r.deadline).toISOString()+
      " · Use "+r.permission+" · "+r.response+" · Read cost 0 cents"),
      button("Update this listing",()=>{
        for(const key of ["buyerId"])values[key].value="";
        values.url.value=r.source.split("#")[0];
        values.window.value=r.windowId;
        values.text.value=r.text;
        values.deadline.value=new Date(r.deadline).toISOString();
        values.permission.value=r.permission;
        service.value=r.serviceId;listingType.value=r.listingType;status.value="withdrawn";reset();
        message.textContent="Enter the original platform buyer identifier and verify the current status before saving.";
      }));
  }
  if(!data?.records?.length)history.append(note("No authorised marketplace observations imported."));
  return disclosure("Marketplace buyer requests",note("Upwork requires an authorised read-only export and permission to retain the evidence. No account is connected here. Keep responses on platform. No contact authority is granted."),fields,history);
}
