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
    pending=true;
    const focused=document.activeElement;
    if(focused===document.body)submit.focus();
    const controls=[...form.querySelectorAll("input,select,textarea,button")].filter(control=>control!==submit);
    const disabled=controls.map(control=>control.disabled);
    let failed=false;
    message.textContent="Saving…";
    try{
      // Capture the values and confirmation before making the fields unavailable.
      const request=save();
      if(controls.includes(focused))submit.focus();
      controls.forEach(control=>{control.disabled=true;});
      submit.setAttribute("aria-disabled","true");
      await request;
      confirmation.checked=false;
      await onSaved();
    }catch(error){
      failed=true;
      confirmation.checked=false;
      message.textContent=error.message||"Save could not be confirmed. Check the values before retrying.";
    }finally{
      controls.forEach((control,index)=>{control.disabled=disabled[index];});
      pending=false;submit.removeAttribute("aria-disabled");
      if(failed && controls.includes(focused) && focused.isConnected && !focused.disabled && document.activeElement===submit)
        focused.focus();
    }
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
