function openCheckout(){
 if(location.hash==='#owner-checkout')location.replace('owner-checkout.html')
}
openCheckout()
window.addEventListener('hashchange',openCheckout)
const {icon,el,button,owner,tasks,thinking,answer,composer,copy,toast}=CloudUI
const q=s=>document.querySelector(s)
const models=['GPT-6 Luna','GPT-6.2 Astra','Claude Fable 5.2','Gemini 4 Neon']
const rates=[[.1,.5],[8,40],[8,40],[3,15]]
let model=models[0]
const thread=q('.thread'),catalog=q('#catalog'),rail=q('.rail')
const embed=location.search==='?embed'
if(embed)document.body.classList.add('embedded')
function report(){
 const details=el('details','report',`<summary class="action">${icon('file')} Review 3 items ${icon('down')}</summary><div class="result"><div class="between">Linen tote <span>+$2.40</span></div><div class="between">Travel mug <span>+$1.80</span></div><div class="between">Canvas apron <span>+$3.15</span></div></div>`)
 return answer({text:'I checked both supplier lists. Three price increases need your review before the next order.',detail:'9:42 am',action:details})
}
function pricing(m){
 const [input,output]=rates[models.indexOf(m)]
 const block=el('div','panel pricing',`<div class="row"><span class="bot">${icon('star')}</span><strong>${m}</strong></div><div class="prices"><div>Input<b>$${input.toFixed(2)}</b></div><div>Output<b>$${output.toFixed(2)}</b></div></div><span class="muted">USD per million tokens · Library snapshot</span>`)
 return block
}
function send({text,model,filename}){
 thread.append(owner((filename?filename+'\n':'')+text))
 const costs=/cost|pric(e|ing)|token|model/i.test(text)
 thread.append(answer({detail:model,text:costs?'Here are the example input and output rates for this model.':'This is a local chat preview. Try asking about model costs, or open the supplier review above. No message or file was sent.',content:costs?pricing(model):null}))
 q('#scroll').scrollTop=q('#scroll').scrollHeight
}
thread.append(owner('What changed in the latest supplier lists?'),tasks(),report())
q('.dock').append(composer({submit:send,models,onModel:m=>model=m}))
const groups={
 'Chat':['owner','thinking','reply','composer'],
 'Connections':['connection','limits','field'],
 'Activity':['chart','tasks','status'],
 'Models':['price','model'],
 'Controls':['actions','switch','notice'],
 'Foundations':['palette','type','rail']
}
function demoComposer(){return composer({models,initial:model,submit:()=>toast('Demo message · Nothing sent')})}
function chart(){
 const e=el('div','panel','<div class="between"><strong>Agent activity</strong><span class="muted">7 days</span></div><h2>84 operations</h2><div class="chart"></div><div class="row muted">Reads · Writes · Tools</div>')
 const data=[[4,2,2],[6,3,3],[8,4,3],[5,4,1],[9,5,4],[4,2,1],[7,4,3]]
 data.forEach((v,i)=>{
  const b=el('div');b.title='Day '+(i+1)+' · '+v.join(' / ')
  v.forEach((n,j)=>{const a=el('i');a.style.cssText='height:'+n*5+'px;background:var(--'+['cyan','violet','pink'][j]+')';b.append(a)})
  e.querySelector('.chart').append(b)
 });return e
}
const samples={
 owner:['Owner message',()=>owner('What changed in the latest supplier lists?')],
 thinking:['Thinking indicator',()=>thinking()],
 reply:['Assistant response',report],
 composer:['Prompt composer',demoComposer],
 connection:['Connection',()=>el('div','panel between','<strong>ChatGPT</strong><span class="row ok">'+icon('done')+' Connected</span>')],
 limits:['Spending limits',()=>el('div','panel','Limits per agent<div class="prices"><div>Monthly<b>US$10</b></div><div>Per request<b>US$0.02</b></div></div>')],
 field:['Text input',()=>el('label','panel field','Display name<input value="Chief of Staff">')],
 chart:['Activity chart',chart],tasks:['Step plan',tasks],
 status:['Status indicators',()=>el('div','panel between','<span class="row ok">'+icon('done')+' Done</span><span class="row wait">'+icon('clock')+' Waiting</span>')],
 price:['Model input and output',()=>pricing(model)],
 model:['Searchable model menu',()=>{const c=demoComposer();c.classList.add('expanded');c.querySelector('.pick').click();return c}],
 actions:['Actions',()=>{const a=el('div','panel between','<button class="action">Back</button><button class="action primary">Continue '+icon('arrow')+'</button>');a.onclick=e=>{if(e.target.closest('button'))toast('Demo · '+e.target.closest('button').innerText)};return a}],
 switch:['Switch',()=>el('label','panel between','Show activity<input type="checkbox" role="switch" checked>')],
 notice:['Notice',()=>{const a=el('div','panel between','<span>Draft saved locally</span>');a.append(button('Dismiss','close',()=>{a.textContent='Dismissed'}));return a}],
 palette:['Colour tokens',()=>{const a=el('div','panel palette');for(const role of ['coal','slate','ink','dim','cyan','violet','pink','gold','mint']){
 const hex=getComputedStyle(document.body).getPropertyValue('--'+role);const b=el('button','',`<i style="background:${hex}"></i>${hex}`);b.title=role;b.onclick=()=>copy(hex);a.append(b)}return a}],
 type:['Typography',()=>el('div','panel','<h2>Geist</h2><strong>Chief of Staff</strong><p>Conversation text at 15 px</p><span class="muted">Metadata at 12 px</span>')],
 rail:['Rail controls',()=>el('div','panel between', ['logo','bot','key','bars','trend','grid','book'].map(icon).join(''))]
}
const nav=[['logo','All components'],['bot','Chat preview'],['key','Connections'],['bars','Activity'],['trend','Models'],['grid','Controls'],['book','Foundations'],['compare','Compare libraries'],['orb','Chat']]
function hideRail(){
 rail.classList.remove('opened')
 q('#mobile').setAttribute('aria-expanded','false')
}
function show(view){
 if(view==='Compare libraries')return compare()
 const chat=view==='Chat preview',all=view==='All components'
 q('#chat').hidden=!chat;catalog.hidden=chat
 q('#title').textContent=chat?'Chief of Staff':all?'Components':view
 q('#library').innerHTML=chat?icon('grid')+'Components':icon('bot')+'Chat preview'
 rail.querySelectorAll('button').forEach(b=>b.title===view?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'))
 hideRail()
 catalog.replaceChildren()
 if(chat)return
 if(all)catalog.append(el('div','row','<a class="solid" href="../library/index.html">Full library</a><a href="owner-checkout.html">Owner checkout</a><a href="tour.html">Workspace tour</a>'))
 for(const [group,keys] of Object.entries(groups)){
  if(!all&&group!==view)continue
  const area=el('section','group','<h2>'+group+'</h2>')
  for(const key of keys){
   const [label,build]=samples[key],part=build()
   const item=el('article','sample','<div class="between"><strong>'+label+'</strong></div>')
   item.firstChild.append(button('Copy '+label+' markup','copy',()=>copy(part.outerHTML)))
   item.append(part);area.append(item)
  }
  catalog.append(area)
 }
 catalog.scrollTop=0
}
nav.forEach(([mark,name],i)=>{
 if(i===6)rail.append(el('div','space'))
 if(embed&&mark==='compare')return
 const b=button(name,mark,()=>show(name),'');if(mark==='orb')b.innerHTML='<span class="orb"></span>';rail.append(b)
})
const dialog=q('#versions')
function compare(){
 hideRail()
 const frames=dialog.querySelectorAll('iframe')
 if(!frames[0].src){frames[0].src='../library/classic.html';frames[1].src='../library/index.html'}
 dialog.showModal()
}
q('#compare').innerHTML=icon('compare')+'Compare'
q('#compare').onclick=compare;q('#close').onclick=()=>dialog.close()
q('#library').onclick=()=>show(catalog.hidden?'All components':'Chat preview')
q('#mobile').innerHTML=icon('menu')
q('#mobile').onclick=()=>{const open=rail.classList.toggle('opened');q('#mobile').setAttribute('aria-expanded',String(open));if(open)rail.querySelector('button').focus()}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&rail.classList.contains('opened')){hideRail();q('#mobile').focus()}})
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.rail,#mobile'))hideRail()})
show('Chat preview')
