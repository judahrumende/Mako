import {el} from "./workspace-ui.js";

export function observationTime(input, timestamp){
  input.type="datetime-local";
  input.step="0.001";
  if(timestamp!=null){
    const date=new Date(timestamp);
    input.value=new Date(timestamp-date.getTimezoneOffset()*60000).toISOString().slice(0,23);
  }
  const original=input.value;
  // Preserve the original instant across local daylight-saving ambiguities.
  return ()=>input.value===original && timestamp!=null ? timestamp : new Date(input.value).getTime();
}

export function evidenceSubmission(form,{confirmation,submit,message,save,onSaved}){
  let pending=false;
  const changed=event=>{if(event.target!==confirmation)confirmation.checked=false;};
  form.addEventListener("input",changed);
  form.addEventListener("change",changed);
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(pending || !confirmation.checked)return;
    pending=true;submit.setAttribute("aria-disabled","true");
    message.textContent="Saving…";
    try{
      await save();
      confirmation.checked=false;
      await onSaved();
    }catch(error){
      confirmation.checked=false;
      message.textContent=error.message||"Save could not be confirmed. Check the values before retrying.";
    }finally{pending=false;submit.removeAttribute("aria-disabled");}
  });
}

export function evidenceActions(form,label,confirmationLabel){
  const confirmation=document.createElement("input");
  confirmation.type="checkbox";confirmation.required=true;
  const submit=el("button","button button-quiet",label);
  submit.type="submit";
  form.append(el("label","",confirmation," "+confirmationLabel),submit);
  return {confirmation,submit};
}
