const app=document.querySelector('#app'), result=document.querySelector('#result');
async function request(action,fields={}){
  const r=await fetch('/api/product-workflows',action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields})}:{});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;
}
function el(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e}
function field(form,label,name,value='',type='text'){const l=el('label',label+' '),i=el('input');i.name=name;i.type=type;i.value=value;l.append(i);form.append(l);return i}
function button(form,label,fn){const b=el('button',label);b.type='button';b.onclick=async()=>{try{const data=await fn();result.textContent=JSON.stringify(data,null,2);await render()}catch(e){result.textContent=e.message}};form.append(b)}
async function render(){
  const data=await request();app.replaceChildren();
  const setup=el('section');app.append(setup);
  setup.append(el('p',data.configured?'Buyer listener configured.':'Buyer listener needs ARCHIPELAGO_PRODUCT_PORT and ARCHIPELAGO_PRODUCT_ORIGIN.'));
  button(setup,'Start buyer listener',()=>request('start',{confirmed:true}));
  const form=el('section'), select=el('select');app.append(form);
  form.append(el('h2','Prepare a branded copy'));
  for(const p of data.catalogue){const o=el('option',p.name);o.value=p.id;select.append(o)}form.append(select);
  const brand=field(form,'Brand','brand'),audience=field(form,'Audience (optional)','audience'),market=field(form,'Market (optional)','market'),voice=field(form,'Voice (optional)','voice');
  button(form,'Check readiness',()=>request('readiness',{template:select.value}));
  button(form,'Inspect sample',()=>request('sample',{template:select.value}));
  button(form,'Save private copy',()=>request('save',{settings:{template:select.value,brand:brand.value,audience:audience.value,market:market.value,voice:voice.value}}));
  app.append(el('h2','Saved copies'));
  for(const c of data.copies){const row=el('section');app.append(row);row.append(el('h3',c.plan.brand),el('p',c.plan.offer),el('p',c.plan.price),el('p',c.approved?'Publication approved':'Private'));
    button(row,c.approved?'Withdraw publication':'Approve publication and price',()=>confirm(c.approved?'Withdraw this publication?':c.plan.offer+' · '+c.plan.price+'\nApprove publication?')?request('publish',{id:c.id,approved:!c.approved}):Promise.resolve({cancelled:true}));
    if(c.approved)row.append(el('p','Buyer path /services/'+c.id));
  }
  app.append(el('h2','Buyer enquiries'));
  for(const q of data.enquiries){const row=el('section');app.append(row);row.append(el('h3',q.buyer+' · '+q.email),el('p',q.id),el('pre',q.input));
    if(!q.quoteApproved&&!q.accepted){const due=field(row,'Payment due date (UTC)','dueDate','','date');button(row,'Draft quote',()=>request('draft',{id:q.id,dueDate:due.value}));}
    if(q.quote){const quote=el('pre',q.quote);row.append(quote);if(!q.quoteApproved)button(row,'Review and approve quote',async()=>{const x=await request('quote',{id:q.id});if(!confirm(JSON.stringify(x.quote,null,2)))return {cancelled:true};return request('approve',{id:q.id,hash:x.hash,approved:true})})}
    if(q.accepted&&!q.reference)button(row,'Issue invoice',()=>request('invoice',{id:q.id,approved:true}));
    if(q.reference){row.append(el('p',q.reference));const statement=field(row,'Bank transaction ID','statement'),amount=field(row,'Amount AUD','amount'),date=field(row,'Date received','date','','date');
      button(row,'Confirm bank receipt',()=>request('payment',{reference:q.reference,statementId:statement.value,amountAud:amount.value,date:date.value,approved:true}));
      button(row,'Generate verified file',()=>request('fulfil',{reference:q.reference}));
      const cost=field(row,'Actual cost in cents','cost','','number'),ce=field(row,'Cost evidence','ce'),ae=field(row,'Separate buyer acceptance evidence','ae');
      button(row,'Record outcome',()=>request('outcome',{reference:q.reference,cost:Number(cost.value),costEvidence:ce.value,acceptance:ae.value,approved:true}));
      const reason=field(row,'Reversal reason','reason');button(row,'Reverse receipt',()=>request('reverse',{reference:q.reference,reason:reason.value,approved:true}));
    }
  }
}
render().catch(e=>result.textContent=e.message);
