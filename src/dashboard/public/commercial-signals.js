import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";
const note=text=>el("p","ws-meta",text);

export function signalPanel(businessId,data){
  const fields=stack(),message=note("");
  message.setAttribute("role","status");
  function field(label,placeholder,multiline=false){
    const input=document.createElement(multiline?"textarea":"input");
    input.placeholder=placeholder;input.maxLength=multiline?90000:400;
    fields.append(el("label","ar-stack",label,input));return input;
  }
  const source=field("Buyer’s public page","https://organisation.example/news/...");
  const permission=field("Permitted use and supporting reference","Public terms or permission reference");
  const attribution=field("Publisher attribution","Publisher name");
  const records=field("Signal records in JSON","Array of signalId, organization, buyerUrl, serviceId, observedAt (Unix milliseconds), status (current or withdrawn), text and problemEvidence (an exact excerpt naming the buyer and its problem).",true);
  const file=document.createElement("input");file.type="file";file.accept=".json,application/json";
  fields.append(el("label","ar-stack","Load a JSON extract",file));
  let confirmed=false;
  function reset(){confirmed=false;check.querySelector("input").checked=false;save.disabled=true;}
  file.addEventListener("change",async()=>{
    reset();const f=file.files?.[0];if(!f)return;
    if(f.size>90000){message.textContent="Choose a JSON file under 90 KB.";return;}
    try{records.value=await f.text();message.textContent="Review the loaded signals before confirming.";}
    catch{message.textContent="The file could not be read.";}
  });
  for(const input of [source,permission,attribution,records])input.addEventListener("input",reset);
  const save=button("Import public signals",async()=>{
    if(!confirmed)return;
    save.disabled=true;
    try{
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"finder-signal-import",businessId,
          sourceUrl:source.value.trim(),permission:permission.value.trim(),attribution:attribution.value.trim(),
          records:JSON.parse(records.value),confirmed:true})});
      message.textContent="Saved · "+Object.entries(result).map(([k,v])=>v+" "+k).join(" · ")+". Refresh handoffs to review.";
      reset();
    }catch{message.textContent="Import unavailable. Check the public page, service, observation and permission.";}
    finally{save.disabled=!confirmed;}
  });
  save.disabled=true;
  const check=toggle("I confirm this Business may use these public buyer pages for research and I have checked the excerpts.",false,on=>{
    confirmed=on;save.disabled=!on;
  });
  fields.append(check,save,message);
  const history=stack();
  for(const r of data?.records??[])history.append(note(r.organization+" · "+r.source+" · Observed "+
    new Date(r.observedAt).toISOString()+" · "+r.disposition+" · "+r.problemEvidence+
    " · Service "+r.serviceId+" · Use "+r.permission+" · "+r.attribution+" · Read cost 0 cents"));
  if(!data?.records?.length)history.append(note("No public signals imported."));
  return disclosure("Public demand signals",note("Import up to 100 observations from the buyer’s own public page. Signals expire after 30 days and remain watch evidence. An explicit request belongs in Public requests. Research grants no contact authority."),fields,history);
}
