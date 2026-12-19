import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";
const note=text=>el("p","ws-meta",text);
export function directoryPanel(businessId,data){
  const fields=stack(),message=note("");
  message.setAttribute("role","status");
  function field(label,placeholder,multiline=false){
    const input=document.createElement(multiline?"textarea":"input");
    input.placeholder=placeholder;
    input.maxLength=multiline?90000:400;
    fields.append(el("label","ar-stack",label,input));
    return input;
  }
  const source=field("Licensed extract URL","https://directory.example/extract");
  const permission=field("Permitted use and licence reference","Licence or agreement and identity research permission");
  const attribution=field("Required attribution","Publisher and attribution statement");
  const records=field("Records in JSON","Array of recordId, organization, domain, verifiedOrganization, verificationUrl, observedAt (Unix milliseconds), status (current or withdrawn)",true);
  const file=document.createElement("input");
  file.type="file";
  file.accept=".json,application/json";
  fields.append(el("label","ar-stack","Load a JSON extract",file));
  let confirmed=false;
  function reset(){
    confirmed=false;
    check.querySelector("input").checked=false;
    save.disabled=true;
  }
  file.addEventListener("change",async()=>{
    reset();
    const selected=file.files?.[0];
    if(!selected)return;
    if(selected.size>90000){message.textContent="Choose a JSON file under 90 KB.";return;}
    try{records.value=await selected.text();message.textContent="File loaded. Review the records and permitted use before confirming.";}
    catch{message.textContent="The selected file could not be read.";}
  });
  for(const input of [source,permission,attribution,records])input.addEventListener("input",reset);
  const save=button("Import directory identities",async()=>{
    if(!confirmed)return;
    save.disabled=true;
    try{
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"finder-directory-import",businessId,
          sourceUrl:source.value.trim(),permission:permission.value.trim(),attribution:attribution.value.trim(),
          records:JSON.parse(records.value),confirmed:true})});
      message.textContent="Saved · "+Object.entries(result).map(([key,value])=>value+" "+key).join(" · ")+". Refresh handoffs to review.";
      confirmed=false;check.querySelector("input").checked=false;
    }catch{message.textContent="Import unavailable. Check the licence, records, verification domains and observation times.";}
    finally{save.disabled=!confirmed;}
  });
  save.disabled=true;
  const check=toggle("I confirm this Business may retain and use this extract for identity research, and have verified each organisation and domain.",false,on=>{
    confirmed=on;save.disabled=!on;
  });
  fields.append(check,save,message);
  const history=stack();
  for(const r of data?.records??[])history.append(note(r.identity+" · "+r.source+" · "+r.disposition+
    " · Observed "+new Date(r.observedAt).toISOString()+" · Use "+r.permission+" · "+r.attribution+
    " · Verification "+r.verificationUrl+" · "+(Date.now()-r.observedAt>30*86400000?"Expired":"Within 30 days")+" · Marginal read cost 0 cents"));
  if(!data?.records?.length)history.append(note("No directory identities imported."));
  return disclosure("Licensed directory extracts",note("Import up to 100 permitted records. Verify the organisation and domain independently. Listings establish identity only and grant no contact authority."),fields,history);
}
