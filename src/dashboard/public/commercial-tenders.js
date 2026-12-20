import {createJsonImport} from "./commercial-json-import.js";
import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle,field as libraryField} from "./workspace-library.js";
const note=text=>el("p","ws-meta",text);
export function tenderPanel(businessId,data){
  const fields=stack(),message=note("");
  message.setAttribute("role","status");
  function field(label,placeholder,multiline=false){
    const wrapper=libraryField(label,{placeholder,type:multiline?"textarea":"text"});
    const input=wrapper.querySelector("input,textarea");
    input.maxLength=multiline?90000:400;
    fields.append(wrapper);return input;
  }
  const source=field("Public notice URL","https://www.tenders.gov.au/...");
  const permission=field("Permitted use and supporting reference","Public terms or permission reference");
  const attribution=field("Publisher attribution","Publisher name");
  const records=field("Notice records in JSON","Array of noticeId, issuer, issuerUrl, serviceId, observedAt (Unix milliseconds), deadline (Unix milliseconds), revision (0 for original), status (open, closed, withdrawn), eligibility (eligible, ineligible, unknown), eligibilityEvidence, text. Amendments may omit unchanged fields.",true);
  const file=document.createElement("input");file.type="file";file.accept=".json,application/json";
  fields.append(el("label","ar-stack","Load a JSON extract",file));
  let confirmed=false;
  function reset(){confirmed=false;check.querySelector("input").checked=false;save.disabled=true;}
  const importer=createJsonImport({records,message,reset,
    loading:on=>{check.querySelector("input").disabled=on;},
    success:"Review the loaded tenders before confirming."});
  file.addEventListener("change",()=>void importer.load(file.files?.[0]));
  for(const input of [source,permission,attribution,records])input.addEventListener("input",()=>importer.invalidate());
  const save=button("Import tender notices",async()=>{
    if(!confirmed||importer.isLoading())return;
    save.disabled=true;
    try{
      const result=await get("/api/commercial-operation",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"finder-tender-import",businessId,
          sourceUrl:source.value.trim(),permission:permission.value.trim(),attribution:attribution.value.trim(),
          records:JSON.parse(records.value),confirmed:true})});
      message.textContent="Saved · "+Object.entries(result).map(([k,v])=>v+" "+k).join(" · ")+". Refresh handoffs to review.";
      reset();
    }catch{message.textContent="Import unavailable. Check the notice, revision, approved service and permission.";}
    finally{save.disabled=!confirmed;}
  });
  save.disabled=true;
  const check=toggle("I confirm this Business may use these notices for research and have checked the issuer and eligibility evidence.",false,on=>{
    confirmed=on&&!importer.isLoading();save.disabled=!confirmed;
  });
  fields.append(check,save,message);
  const history=stack();
  for(const r of data?.records??[])history.append(note(r.issuer+" · "+r.source+" · Revision "+r.revision+
    " · Closing "+new Date(r.deadline).toISOString()+" · "+r.eligibility+" · "+r.eligibilityEvidence+
    " · Observed "+new Date(r.observedAt).toISOString()+" · "+r.disposition+" · Use "+r.permission+
    " · "+r.attribution+" · Read cost 0 cents"));
  if(!data?.records?.length)history.append(note("No tender notices imported."));
  return disclosure("Tender notices",note("Import up to 100 permitted notices from the issuer or AusTender. Use an approved service ID. Amendments retain the original notice ID and increase the revision by one. Research grants no contact authority."),fields,history);
}
