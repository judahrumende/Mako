import { action, card, field, meta, row, stack, status } from "./workspace-library.js";
import { el } from "./workspace-dom.js";
import { aud, link } from "./workspace-ui.js";

const app=document.querySelector("#app"), result=document.querySelector("#result");
let draft={template:"",brand:"",audience:"",market:"",voice:""};
async function request(action,fields={}){
  const r=await fetch("/api/product-workflows",action?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...fields})}:{});
  const data=await r.json();if(!r.ok)throw Error(data.error||"Request failed.");return data;
}
function message(text,error=false){
  result.textContent=text;result.dataset.tone=error?"error":"success";
}
function control(label,fn,variant="secondary"){
  return action(label,async event=>{
    const button=event.currentTarget;button.disabled=true;
    try{await fn();}catch(e){message(e.message,true);}finally{button.disabled=false;}
  },variant);
}
async function change(action,fields,text){
  await request(action,fields);await render();message(text);
}
function input(label,options={}){
  const wrapper=field(label,options);return [wrapper,wrapper.querySelector("input,textarea,select")];
}
function required(label,options={}){
  const [wrapper,control]=input(label,options);control.required=true;return [wrapper,control];
}
function section(title,description){
  return el("section","product-stage",el("h2","",title),el("p","",description));
}
function quoteView(q){
  return stack(el("strong","",q.product),el("p","",q.scope),
    el("p","",aud(q.priceCents)+" · Due "+q.dueDate),meta("Buyer accepts the quoted scope and price."));
}
async function render(){
  const data=await request();app.replaceChildren();
  const connection=card(el("h3","","Buyer listener"),
    status(data.listener?"Listening locally":data.configured?"Ready to start":"Not configured",data.listener?"success":"neutral"),
    el("p","",data.configured?"Public HTTPS reachability must be verified independently.":"Set ARCHIPELAGO_PRODUCT_PORT and ARCHIPELAGO_PRODUCT_ORIGIN before starting."));
  if(data.configured&&!data.listener)connection.append(control("Start buyer listener",async()=>{
    if(confirm("Start the local buyer listener for "+data.origin+"?"))await change("start",{confirmed:true},"Buyer listener started locally.");
  }));
  const prepare=section("1. Prepare a branded copy","Choose the download and give it a distinct brand. Saved copies keep their original terms.");
  prepare.append(connection);
  const form=card();
  const select=el("select","ar-input");select.required=true;select.setAttribute("aria-label","Product");
  for(const p of data.catalogue)select.append(new Option(p.name,p.id));
  select.value=draft.template||data.catalogue[0]?.id||"";
  draft.template=select.value;select.onchange=()=>{draft.template=select.value;details.replaceChildren();};
  form.append(el("label","ar-field",el("strong","","Product"),select));
  for(const [key,label] of [["brand","Brand"],["audience","Audience (optional)"],["market","Market (optional)"],["voice","Voice (optional)"]]){
    const [wrapper,c]=input(label,{value:draft[key]});c.maxLength=90;
    if(key==="brand")c.required=true;
    c.oninput=()=>draft[key]=c.value;form.append(wrapper);
  }
  const details=el("div","product-result");
  form.append(row(
    control("Check readiness",async()=>{
      const r=await request("readiness",{template:select.value});
      details.replaceChildren(el("h3","","Readiness"),status(r.sampleVerified?"Sample verified":"Sample failed",r.sampleVerified?"success":"failed"),
        ...r.blockers.map(b=>el("p","",b)),el("p","",r.externalReachability));
    }),
    control("Inspect sample",async()=>{
      const r=await request("sample",{template:select.value});
      details.replaceChildren(el("h3","",r.filename),el("p","",r.content));
    }),
    control("Save private copy",async()=>{
      if(![...form.querySelectorAll("input,select")].every(c=>c.reportValidity()))return;
      await request("save",{settings:{...draft,template:select.value}});
      draft={template:select.value,brand:"",audience:"",market:"",voice:""};
      await render();message("Private copy saved.");
    },"primary")
  ),details);
  prepare.append(form);app.append(prepare);
  const copies=section("2. Review publication","Approve the exact offer and price before its buyer page becomes available.");
  if(!data.copies.length)copies.append(card(el("p","","No saved copies yet.")));
  for(const c of data.copies){
    const p=c.plan, item=card(el("h3","",p.brand),status(c.approved?"Publication approved":"Private",c.approved?"success":"neutral"),
      el("p","",p.offer),el("strong","",p.price));
    if(c.approved&&data.origin)item.append(link("Open buyer page",data.origin+"/services/"+c.id));
    item.append(control(c.approved?"Withdraw publication":"Approve publication and price",async()=>{
      if(confirm(c.approved?"Withdraw this publication?":p.offer+" · "+p.price+"\nApprove publication?"))
        await change("publish",{id:c.id,approved:!c.approved},c.approved?"Publication withdrawn.":"Publication approved.");
    }));copies.append(item);
  }
  app.append(copies);
  const enquiries=section("3. Buyer enquiries and orders","Review the buyer’s input and exact quote. Release requires an active matching bank receipt.");
  enquiries.append(control("Refresh orders",async()=>{await render();message("Orders refreshed.");}));
  if(!data.enquiries.length)enquiries.append(card(el("p","","No buyer enquiries yet.")));
  for(const q of data.enquiries){
    const copy=data.copies.find(c=>c.id===q.copyId);
    const item=card(el("h3","",q.buyer),meta(q.email+" · "+(copy?.plan.brand??"Download")),
      el("details","",el("summary","","Review authorised input"),el("pre","product-input",q.input)));
    const stage=q.reversed?"Receipt reversed":q.acceptance?"Outcome recorded":q.hasOutput?"File ready":q.paid?"Bank receipt confirmed":q.reference?"Awaiting bank receipt":q.accepted?"Buyer accepted":q.quoteApproved?"Awaiting buyer acceptance":q.quote?"Quote drafted":"New enquiry";
    item.append(status(stage,q.reversed?"attention":q.acceptance||q.hasOutput?"success":"waiting"));
    if(q.reversed&&q.reversalReason)item.append(meta(q.reversalReason));
    if(!q.reversed){
      if(!q.accepted&&!q.quoteApproved){
        const [due,date]=required("Payment due date (UTC)",{type:"date",value:q.quote?JSON.parse(q.quote).dueDate:""});
        item.append(due,control("Draft quote",async()=>{
          if(!date.reportValidity())return;
          await change("draft",{id:q.id,dueDate:date.value},"Quote drafted for review.");
        }));
      }
      if(q.quote){
        const quote=JSON.parse(q.quote);item.append(quoteView(quote));
        if(!q.quoteApproved)item.append(control("Review and approve quote",async()=>{
          const x=await request("quote",{id:q.id});
          if(confirm(x.quote.brand+" · "+x.quote.product+"\n"+x.quote.scope+"\n"+aud(x.quote.priceCents)+" · Due "+x.quote.dueDate+"\nApprove this exact quote?"))
            await change("approve",{id:q.id,hash:x.hash,approved:true},"Quote approved for buyer acceptance.");
        },"primary"));
      }
      if(q.accepted&&!q.reference)item.append(control("Issue invoice",async()=>{
        if(confirm("Issue the invoice for the accepted quote?"))await change("invoice",{id:q.id,approved:true},"Invoice issued.");
      },"primary"));
      if(q.reference){
        item.append(meta("Invoice reference · "+q.reference));
        if(!q.paid){
          const [s,statement]=required("Bank transaction ID"),[a,amount]=required("Amount AUD"),[d,date]=required("Date received",{type:"date"});
          item.append(s,a,d,control("Confirm bank receipt",async()=>{
            if(![statement,amount,date].every(c=>c.reportValidity()))return;
            if(confirm("Confirm this exact deposit in your bank statement?"))
              await change("payment",{reference:q.reference,statementId:statement.value,amountAud:amount.value,date:date.value,approved:true},"Bank receipt confirmed.");
          },"primary"));
        }else{
          if(!q.hasOutput)item.append(control("Generate verified file",()=>change("fulfil",{reference:q.reference},"Verified file ready for the buyer."),"primary"));
          if(q.downloaded&&!q.acceptance){
            const [c,cost]=required("Actual cost in cents",{type:"number"}),[e,ce]=required("Cost evidence"),[a,ae]=required("Separate buyer acceptance evidence");
            cost.min="0";cost.step="1";cost.value="0";
            item.append(c,e,a,control("Record outcome",async()=>{
              if(![cost,ce,ae].every(c=>c.reportValidity()))return;
              if(confirm("Confirm these costs and separate buyer acceptance?"))
                await change("outcome",{reference:q.reference,cost:Number(cost.value),costEvidence:ce.value,acceptance:ae.value,approved:true},"Outcome recorded.");
            }));
          }else if(!q.downloaded&&q.hasOutput)item.append(meta("Waiting for the buyer to download the file."));
          const [r,reason]=required("Reversal reason");
          const reversal=el("details","",el("summary","","Reverse a bank receipt"),r,control("Reverse receipt",async()=>{
            if(!reason.reportValidity())return;
            if(confirm("Reverse this confirmed receipt? Download access will stop."))
              await change("reverse",{reference:q.reference,reason:reason.value,approved:true},"Receipt reversed.");
          }));
          item.append(reversal);
        }
      }
    }
    enquiries.append(item);
  }
  app.append(enquiries);
}
render().catch(e=>message(e.message,true));
