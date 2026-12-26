import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,toggle} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
const api="/api/commercial-operation";
function select(label,options){
  const input=document.createElement("select");
  input.setAttribute("aria-label",label);
  for(const [value,text] of options){
    const o=document.createElement("option");o.value=value;o.textContent=text;input.append(o);
  }
  return input;
}
function field(label,type,placeholder){
  const input=document.createElement("input");input.type=type;input.placeholder=placeholder;input.maxLength=600;
  return {input,node:el("label","ar-stack",label,input)};
}
export function introductionPanel(businessId,initial){
  const panel=disclosure("Automatic introductions"),content=stack(),message=note("");
  message.setAttribute("role","status");
  let page=0,data=initial;
  panel.append(note("Bind the operating Business to its seller and approved communication scope. Record the buyer's permission separately. Eligible introductions can then be sent automatically."),content,message);
  async function refresh(offset=page){
    try{
      const result=await get(api+"/finders?businessId="+encodeURIComponent(businessId)+"&offset="+offset);
      data=result.introductions;page=offset;render();
    }catch{message.textContent="Introduction records unavailable. Refresh to retry.";}
  }
  async function save(action,fields){
    try{
      await get(api,{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,businessId,...fields,confirmed:true})});
      message.textContent="Introduction settings saved.";
      await refresh();
    }catch(error){message.textContent=error instanceof Error?error.message:"Unable to save. Check the current scope and records.";}
  }
  function confirmButton(label,description,fn){
    const action=button(label,fn);action.disabled=true;
    return [toggle(description,false,on=>{action.disabled=!on;}),action];
  }
  function render(){
    content.replaceChildren();
    const seller=data?.seller;
    content.append(note(seller?"Seller · "+seller.seller+" · "+seller.offerId:"No seller bound."));
    const copies=data?.copies??[];
    if(copies.length){
      const copy=select("Seller copy",copies.map(c=>[c.id,c.brand+" · "+c.template+" · "+c.account]));
      content.append(el("label","ar-stack","Seller copy",copy),
        ...confirmButton("Bind seller","I confirm this seller belongs to this Business and the standing communication scope is approved.",
          ()=>save("introduction-seller",{copyId:copy.value,revision:seller?.revision??0})));
    }else content.append(note("Configure a Business seller and inbox first."));
    if(seller){
      const buyers=data.buyers??[];
      for(const b of buyers.filter(b=>b.restriction)){
        content.append(note(b.identity+" · "+b.restriction.label+". "+b.restriction.nextAction+"."));
      }
      const qualified=buyers.filter(b=>b.state==="qualified" && b.contact!=="denied");
      if(qualified.length){
        const buyer=select("Qualified buyer",qualified.map(b=>[b.buyerId,b.identity]));
        const recipient=field("Recipient email","email","buyer@example.com");
        const evidence=field("Evidence of permission for this offer","text","Request or consent reference");
        const expiry=field("Permission expires","datetime-local","");
        content.append(el("label","ar-stack","Qualified buyer",buyer),recipient.node,evidence.node,expiry.node,
          ...confirmButton("Record permission","I verified this recipient's permission to receive this offer from the bound seller.",
            ()=>save("introduction-permission",{buyerId:buyer.value,offerId:seller.offerId,recipient:recipient.input.value.trim().toLowerCase(),
              evidence:evidence.input.value.trim(),expiresAt:new Date(expiry.input.value).getTime()})));
      }else content.append(note("No buyers on this page are eligible for an introduction."));
      for(const b of buyers.filter(b=>b.permission?.enabled)){
        content.append(note(b.identity+" · "+b.permission.recipient+" · Permission expires "+new Date(b.permission.expiresAt).toISOString()),
          button("Withdraw permission",()=>{if(window.confirm("Withdraw permission and suppress future contact to this recipient?"))
            void save("introduction-withdraw",{buyerId:b.buyerId});}));
      }
    }
    for(const e of data?.effects??[])content.append(note(e.id+" · "+e.state+" · "+e.spec.recipient+" · "+e.spec.subject+
      (e.reasons?.length?" · "+e.reasons.join(" "):"")));
    content.append(el("div","ws-actions",button("Previous buyers",()=>refresh(Math.max(0,page-100))),
      button("Next buyers",()=>refresh(page+100)),button("Refresh introductions",()=>refresh())));
  }
  render();
  return panel;
}
