// Small DOM components. Caller-provided copy is always assigned as text.
window.CloudUI = (() => {
const paths={
 logo:'M2 16c5-1 6-7 12-3s6 2 8 1M2 21c5-1 6-7 12-3s6 2 8 1',
 bot:'M2 11v4m20-4v4',key:'M21 8a6 6 0 0 1-8 5.65L6 21H3v-4l7-7A6 6 0 1 1 21 8ZM16 7h.1',
 bars:'M4 20v-8m5 8V5m6 15V9m5 11V3',trend:'M4 16l5-6 5 3 6-7M3 4v16h18',
 book:'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
 bag:'M4 8h16l1 13H3L4 8Zm5 0V6a3 3 0 1 1 6 0v2',
 copy:'M9 9h11v12H9zM15 5V3H4v12h1',
 plus:'M12 4v16M4 12h16',down:'m6 9 6 6 6-6',up:'M12 20V4m-7 7 7-7 7 7',
 arrow:'M4 12h16m-7-7 7 7-7 7',close:'M6 6l12 12M6 18 18 6',
 check:'m5 12 4 4 10-10',done:'m8 12 3 3 5-6',clock:'M12 7v5l3 2',
 file:'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h6',
 menu:'M3 6h18M3 12h18M3 18h18',compare:'M3 4h18v16H3zM12 4v16',
 edit:'M4 16 16 4l4 4L8 20H4zM14 6l4 4',redo:'M3 4v6h6M3 10a9 9 0 1 1 1 7',
 star:'m12 2 2.8 7.2L22 12l-7.2 2.8L12 22l-2.8-7.2L2 12l7.2-2.8Z'
}
const extras={
 logo:'<circle cx="12" cy="5" r="2.6" fill="currentColor" stroke="none"/>',
 bot:'<rect x="5" y="5" width="14" height="15" rx="5" fill="currentColor"/><g stroke="none" fill="#141517"><circle cx="9.5" cy="12" r="1.25"/><circle cx="14.5" cy="12" r="1.25"/></g>',
 grid:[[7,7],[17,7],[7,17],[17,17]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="4"/>`).join('')
}
function icon(name){
 return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${extras[name]||''}${['done','clock'].includes(name)?'<circle cx="12" cy="12" r="9"/>':''}<path d="${paths[name]||''}"/></svg>`
}
function el(tag,css='',html=''){
 const e=document.createElement(tag);e.className=css;e.innerHTML=html;return e
}
function button(label,mark,click,css='icon'){
 const b=el('button',css,icon(mark));b.type='button';b.setAttribute('aria-label',label);b.title=label;b.onclick=click;return b
}
function owner(text){
 const e=el('div','owner');e.textContent=text;return e
}
function tasks(){
 const list=el('section','plan','<div>Supplier review</div><ol></ol>')
 for(const [i,title] of ['Match supplier records','Compare prices','Review flagged items'].entries()){
  const item=el('li','', '<span>'+icon(i===2?'bars':'check')+'</span>')
  item.append((i+1)+'. '+title)
  if(i===2)item.setAttribute('aria-current','step')
  else item.firstChild.setAttribute('aria-label','Completed')
  list.lastChild.append(item)
 }
 return list
}
function thinking(text='Checking price changes…'){
 const e=el('div','row pending',icon('clock'))
 e.append(text)
 return e
}
async function copy(text){
 try{await navigator.clipboard.writeText(text);toast('Copied')}catch{
 const field=el('textarea');field.value=text;document.body.append(field);field.select()
 const ok=document.execCommand('copy');field.remove();toast(ok?'Copied':'Copy unavailable')
 }
}
let timer
function toast(text){
 const n=document.querySelector('#notice');if(!n)return
 n.textContent=text
 n.toggleAttribute('data-visible',true)
 clearTimeout(timer)
 timer=setTimeout(async()=>{
  n.removeAttribute('data-visible')
  await Promise.allSettled(n.getAnimations().map(a=>a.finished))
  if(!n.hasAttribute('data-visible'))n.textContent=''
 },2100)
}
function answer({text,content,action,label='Chief of Staff',detail='Just now'}){
 const e=el('article','reply',`<div class="between"><div class="row head"><span class="bot">${icon('bot')}</span><span></span><time></time></div></div><div class="answer"><p></p></div>`)
 e.querySelector('.head span:nth-child(2)').textContent=label
 e.querySelector('time').textContent=detail
 e.querySelector('p').textContent=text
 e.firstChild.append(button('Copy response','copy',()=>copy([text,content?.innerText].filter(Boolean).join('\n'))))
 if(content)e.lastChild.append(content)
 if(action)e.lastChild.append(action)
 return e
}
function composer({submit,models,initial,onModel}){
 let model=initial||models[0],file
 const form=el('form','composer',`<input type="file" hidden><textarea rows="1" aria-label="Message Chief of Staff" placeholder="Message Chief of Staff"></textarea>
 <div class="between"><div class="row"><button type="button" class="icon" aria-label="Attach file">${icon('plus')}</button><button type="button" class="pick" aria-expanded="false"></button></div><button class="send" aria-label="Send message" disabled>${icon('up')}</button></div>
 <div class="menu" hidden><input type="search" aria-label="Search models" placeholder="Search models"><div></div></div>`)
 const q=s=>form.querySelector(s),field=q('textarea'),pick=q('.pick'),menu=q('.menu'),search=q('[type=search]'),upload=q('[type=file]')
 function showModel(){
  pick.innerHTML=icon('star')+'<span></span>'+icon('down')
  pick.querySelector('span').textContent=model
  pick.setAttribute('aria-label','Choose model, '+model)
 }
 function toggle(open){
  menu.hidden=!open;pick.setAttribute('aria-expanded',String(open))
  if(open){search.value='';filter();search.focus()}else pick.focus()
 }
 function filter(){
  const list=menu.lastChild;list.replaceChildren()
  models.filter(m=>m.toLowerCase().includes(search.value.trim().toLowerCase())).forEach(m=>{
   const b=el('button');b.type='button';b.textContent=m
   if(m===model)b.insertAdjacentHTML('beforeend',icon('check'))
   b.onclick=()=>{model=m;showModel();toggle(false);onModel?.(m)}
   list.append(b)
  })
  if(!list.children.length)list.textContent='No matching models'
 }
 showModel();pick.onclick=()=>toggle(menu.hidden);search.oninput=filter
 menu.onkeydown=e=>{
  if(e.key==='Escape'){e.preventDefault();toggle(false);return}
  const targets=[search,...menu.querySelectorAll('button')]
  if(e.key==='Enter'&&e.target===search){e.preventDefault();targets[1]?.click()}
  if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();targets[(targets.indexOf(e.target)+(e.key==='ArrowDown'?1:-1)+targets.length)%targets.length].focus()}
 }
 // Safari leaves buttons unfocused on pointer activation. Retain search focus until selection.
 menu.onpointerdown=e=>{if(e.target.closest('button'))e.preventDefault()}
 pick.onpointerdown=e=>{if(!menu.hidden)e.preventDefault()}
 form.onfocusout=e=>{if(!menu.hidden&&!menu.contains(e.relatedTarget)&&e.relatedTarget!==pick){menu.hidden=true;pick.setAttribute('aria-expanded','false')}}
 q('.icon').onclick=()=>upload.click()
 upload.onchange=()=>{
  file=upload.files[0];q('.filename')?.remove()
  if(file){
   const b=button('Remove attachment','close',()=>{file=null;upload.value='';b.remove()},'filename')
   b.prepend(file.name);field.before(b);field.focus()
  }
 }
 field.oninput=()=>{field.style.height='auto';field.style.height=field.scrollHeight+'px';q('.send').disabled=!field.value.trim()}
 field.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit()}}
 form.onsubmit=e=>{
  e.preventDefault();const text=field.value.trim()
  if(!text)return
  submit({text,model,filename:file?.name});field.value='';field.oninput();upload.value='';file=null;q('.filename')?.remove();field.focus()
 }
 return form
}
return {icon,el,button,owner,tasks,thinking,answer,composer,copy,toast}
})()
