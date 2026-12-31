import { metricText } from "./workspace-dom.js";
// Each framing is [left, top, width, height, horizontal focus, vertical focus].
// Use a second clean region for banners when the original contains overlaid UI.
export const scenes=[
 {name:'golden',grainRadius:1.15,frame:[0,0,736,1313,.5,.75],bannerY:.42},
 {name:'flock',grainRadius:0.34,frame:[0,0,736,1308,.5,.64],bannerY:.45},
 {name:'valley',grainRadius:0.45,frame:[778,61,420,690,.5,.43],banner:[0,75,420,675,.5,.19]},
 {name:'midnight',grainRadius:3.2,edgeRadius:2.08,frame:[0,0,1152,2048,.5,.81],bannerY:.96},
 {name:'ruins',grainRadius:1.2,edgeRadius:1,frame:[2,0,313,675,.5,.76],banner:[0,428,1198,246,.67,.5]},
 {name:'spiral',grainRadius:0.65,frame:[0,0,1199,509,.39,.5],bannerY:.95},
 {name:'desert',grainRadius:0.5,frame:[37,41,356,569,.5,.54],bannerY:.56},
 {name:'paper',grainRadius:2.6,frame:[0,110,240,650,.5,.72],banner:[0,556,1024,211,.53,.5]},
 {name:'signal',grainRadius:4.6,frame:[207,18,402,334,.48,.5],banner:[76,46,664,305,.5,.15]},
 {name:'field',grainRadius:2.1,frame:[0,185,195,549,.5,.39],banner:[0,444,1200,290,.6,.1]},
];
// Normalise the filter to the source resolution. Blend clean detail back
// only where neighbouring tones diverge enough to indicate an edge.
function landscapeFilter(img,scene){
 const id="coast-detail-"+scene.name;
 if(!document.getElementById(id)){
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("width","0");
  svg.setAttribute("height","0");
  svg.setAttribute("aria-hidden","true");
  svg.style.position="absolute";
  const filter=document.createElementNS(svg.namespaceURI,"filter");
  filter.id=id;
  filter.setAttribute("primitiveUnits","objectBoundingBox");
  filter.setAttribute("color-interpolation-filters","sRGB");
  function pass(type,attrs){
   const node=document.createElementNS(svg.namespaceURI,type);
   for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
   filter.append(node);
  }
  const radius=scene.grainRadius;
  const edgeRadius=scene.edgeRadius ?? radius;
  const detail=edgeRadius<1 ? "SourceGraphic" : "clean";
  const deviation=r=>r/img.naturalWidth+" "+r/img.naturalHeight;
  if(detail==="clean")pass("feGaussianBlur",{in:"SourceGraphic",stdDeviation:deviation(edgeRadius),result:"clean"});
  pass("feGaussianBlur",{in:"SourceGraphic",stdDeviation:deviation(radius*1.95),result:"base"});
  pass("feBlend",{in:detail,in2:"base",mode:"difference"});
  pass("feColorMatrix",{type:"matrix",values:
    "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  6 10 2 0 -0.22"});
  pass("feGaussianBlur",{stdDeviation:deviation(radius),result:"edges"});
  pass("feComposite",{in:detail,in2:"base",operator:"arithmetic",k2:1.65,k3:-.65});
  pass("feComposite",{in2:"edges",operator:"in"});
  pass("feComposite",{in2:"base",operator:"over"});
  svg.append(filter);
  document.body.append(svg);
 }
 return "url(#"+id+")";
}
function crop(img){
 const scene=scenes[Number(img.dataset.scene)];
 const box=img.parentElement;
 const width=box.clientWidth,height=box.clientHeight;
 if(!width||!height||!img.naturalWidth)return;
 const ratio=width/height;
 const [x,y,w,h,fx,fy]=ratio>=1.25 && scene.banner ? scene.banner : scene.frame;
 const scale=Math.max(width/w,height/h);
 // Ease the vertical framing toward its panoramic position as the card widens.
 const t=Math.min(1,Math.max(0,(ratio-.94)/1.98));
 const focusY=fy+((scene.bannerY??fy)-fy)*Math.sqrt(t);
 Object.assign(img.style,{
  width:img.naturalWidth*scale+'px',height:img.naturalHeight*scale+'px',
  left:((width-w*scale)*fx-x*scale)+'px',top:((height-h*scale)*focusY-y*scale)+'px'
 });
}
import { workspaceIcon, el, link, agentAvatar, aud } from "./workspace-ui.js";
export const businessName=document.querySelector('meta[name="archipelago-business"]')?.content || "Main business";
const resize=new ResizeObserver(entries=>requestAnimationFrame(()=>entries.forEach(({target})=>target.isConnected&&target.querySelectorAll("img").forEach(crop))));
class Horizon extends HTMLElement {
 connectedCallback(){resize.observe(this);this.refresh()}
 disconnectedCallback(){resize.unobserve(this)}
 refresh(){
  if(getComputedStyle(this).display==="none")return;
  const now=new Date();
  const day=(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())-Date.UTC(2026,11,15))/86400000;
  const offset=this.dataset.slot!==undefined?Number(this.dataset.slot):this.dataset.business==="Main business"?0:Array.from(this.dataset.business).reduce((v,c)=>(31*v+c.codePointAt(0))>>>0,0)%9+1;
  const index=((day*3+offset)%scenes.length+scenes.length)%scenes.length;
  if(this.dataset.scene===String(index))return;
  this.dataset.scene=index;
  const image=new Image();
  image.alt="";image.dataset.scene=index;
  image.onload=()=>{if(this.dataset.scene===String(index)){image.style.filter=landscapeFilter(image,scenes[index]);this.replaceChildren(image);crop(image)}};
  image.src="/coast/landscapes/"+scenes[index].name+".png";
 }
}
customElements.define("coast-horizon",Horizon);
function refreshHorizons(){
 document.querySelectorAll("coast-horizon").forEach(node=>node.refresh());
}
document.addEventListener("workspace:theme",refreshHorizons);
function midnight(){
 refreshHorizons();
 const now=new Date();now.setHours(24,0,0,100);setTimeout(midnight,now.getTime()-Date.now());
}
midnight();
export function horizon(name=businessName){
 const node=el("coast-horizon");node.dataset.business=name;node.setAttribute("aria-hidden","true");return node;
}
// Source-space paths retain the supplied artwork and omit the poster surrounds.
const sizes=[[736,736],[736,981],[736,736],[736,920],[1199,851],[1200,900]];
const designs=[
 ['Onboarding',6,[207,58,319,261],'#373342',
 'M217 233V115Q218 98 236 98H301L362 125H493Q515 126 515 148V252Z',
 'M225 91Q223 79 235 77L316 58Q322 57 329 61L370 85L393 201L254 217Z',
 'M363 86Q365 72 380 75L456 87Q465 88 471 96L503 135L491 224L344 197Z',
 'M207 205Q206 178 232 178H319C340 178 340 165 363 165H500Q527 165 526 192L520 292Q520 318 493 318H238Q212 318 212 294Z'],
 ['Design System',6,[683,86,301,233],'#548aed',
 'M685 254V118Q685 96 707 96H779L823 126H960Q982 126 982 150V262Z',
 'M707 157Q703 146 716 141L755 127Q769 123 774 137L802 207L730 226Z',
 'M777 119Q774 95 793 93L856 87Q878 85 881 105L883 132Q889 111 906 116L946 126Q960 129 956 146L936 215H787Z',
 'M684 204Q684 179 710 179H788C810 179 807 165 834 165H957Q984 165 984 193V293Q984 319 957 319H711Q684 319 684 293Z'],
 ['Documents',6,[685,499,296,226],'#e4ad2c',
 'M685 670V530Q685 506 710 506H781L820 535H953Q977 535 977 559V681Z',
 'M702 548Q696 532 712 527L782 501Q795 496 809 505L837 518L852 610L727 622Z',
 'M817 533Q819 510 836 512L916 524Q923 525 931 536L958 573L947 623L803 613Z',
 'M685 615Q685 590 708 590H777C799 590 800 577 823 577H919L925 568Q942 562 944 582L981 589L977 620V701Q977 725 954 725H710Q685 725 685 701Z'],
 ['Integrations',6,[218,501,297,223],'#dfdfdf',
 'M218 669V528Q218 503 241 503H325L386 533H490Q514 533 514 559V667Z',
 'M242 564Q236 544 254 540L298 522Q316 514 325 536L348 605L263 623Z',
 'M323 534Q325 501 344 502L400 506Q422 508 417 537L416 551Q423 528 448 533L485 545Q504 550 500 570L492 618H313Z',
 'M218 616Q218 589 244 589H310C341 589 332 575 370 575H491Q515 575 515 600V700Q515 724 491 724H242Q218 724 218 701Z'],
 ['Frost',5,[331,234,540,383],'#ebebeb',
 'M331 558V272Q331 235 369 235H463C495 235 489 268 518 268H833Q870 268 870 305V564Z',null,null,
 'M331 362Q331 312 378 312H823Q870 312 870 358V578Q870 617 831 617H369Q331 617 331 578Z'],
 ['Barcode',2,[131,297,478,378],'#202020',
 'M131 596V327Q131 297 161 297H261C289 297 285 327 318 327H579Q609 327 609 357V600Z',null,null,
 'M131 389Q131 356 164 356H575Q609 356 609 389V642Q609 675 576 675H164Q131 675 131 642Z'],
 ['Hello World',1,[110,146,516,434],'#141615',
 'M110 516V189Q110 146 154 146H252C285 146 298 186 343 186H582Q626 186 626 228V511Z',null,null,
 'M110 263Q110 220 152 220H583Q626 220 626 263V537Q626 580 583 580H153Q110 580 110 537Z'],
 ['Command',3,[245,233,250,277],'#242326','M245 257Q245 250 253 245L272 233L486 276Q495 277 495 288L491 487Q491 493 485 496L471 508Q467 511 460 509L255 460Q248 458 248 451Z'],
 ['Broadcast',4,[193,296,363,336],'#333','M193 317Q193 296 214 296H536Q556 296 556 317L554 611Q554 632 536 632H213Q195 632 195 611Z']
];
const defaults=[0,1,5];
const key=id=>'arch-folders-art-'+id;
function saved(d){
 const index=designs.findIndex(([name])=>name===localStorage.getItem(key(d.id)));
 return index<0?defaults[d.i]:index;
}
function art(index,id){
 const [name,file,[x,y,w,h],color,back,left,right,front]=designs[index];
 const [width,height]=sizes[file-1];
 const scale=Math.min(181/w,144/h);
 const transform='translate('+(100-(x+w/2)*scale)+' '+(80-(y+h/2)*scale)+') scale('+scale+')';
 const defs=[back,left,right,front].map((path,n)=>path?`<clipPath id="cut-${id}-${n}"><path d="${path}"/></clipPath>`:'').join('');
 const texture=n=>`<g transform="${transform}"><image width="${width}" height="${height}" href="/coast/collection/${file}.png" clip-path="url(#cut-${id}-${n})"/></g>`;
 const start=`<svg class="folder" viewBox="0 0 200 156" aria-hidden="true" data-art="${index}"><defs>${defs}</defs>`;
 if(!front)return start+texture(0)+'</svg>';
 const base=left?`<path transform="${transform}" fill="${color}" d="${back}"/>`:`<g transform="${transform}"><path d="${back}" fill="${color}"/><g clip-path="url(#cut-${id}-0)"><image width="${width}" height="${height}" href="/coast/collection/${file}.png" clip-path="inset(0 0 ${height-[0,0,0,0,315,358,221][index]}px 0)"/></g></g>`;
 const insert=n=>left?texture(n):`<g><rect x="${n===1?30:99}" y="58" width="69" height="68" rx="5" fill="${index===4?'#e5ebe9':'#484a4c'}"/><path d="M${n===1?41:110} 69h43m-43 7h29" stroke="#aaa" stroke-width="2"/></g>`;
 return start+base+insert(1)+insert(2)+texture(3)+'</svg>';
}
export function businessCard(b,index,team=false){
 const here=b.origin==="";
 const dest=b.origin===undefined?null:b.origin+(!b.chief?"/agents/new/chief-of-staff":team?"/agents?bot=chief-of-staff&view=overview":here?"/workspace?business=1":"/workspace");
 const tile=dest?link("",dest,"coast-tile"):el("div","coast-tile");
 if(b.id)tile.dataset.businessId=b.id;
 if(team)tile.classList.add("coast-team");
 const folder=el("span","coast-folder");
 // Only bundled SVG geometry and numeric ids enter this markup.
 folder.innerHTML=art(saved({id:b.name,i:index%3}),"slot"+index);
 const label=b.partial?"Some records unavailable":b.chief?b.workers+" worker"+(b.workers===1?"":"s"):"Chief setup required";
 const owner=b.chief?agentAvatar({name:b.chief,id:"chief-of-staff",business:b.name,avatar:b.avatar}):null;
 const scene=horizon(b.name);
 scene.dataset.slot=index;
 tile.append(scene,team?owner:folder,
  el("span","coast-caption",el("span","coast-byline",team?null:owner,team?b.name:b.chief||label),
    el("strong","",team?b.chief:b.name),b.chief?el("small","",label):null),
  el("span","coast-total",Number.isFinite(b.grossCents)?metricText(aud(b.grossCents)):"Unavailable"));
 if(!team)return tile;
 const wrap=el("article","coast-team-wrap",tile);
 const status=b.partial?"Status unavailable":b.unconfirmed?"Check activity":b.attention?b.attention+" need review":b.working?b.working+" working":"Idle";
 const footer=el("div","coast-team-footer",el("span","",status));
 if(b.origin!==undefined)for(const [path,icon,title] of [["/workspace","work","Business"],["/jobs","activity","Jobs"],["/chief","chief","Chat"]]){
   const action=link(workspaceIcon(icon),b.origin+path,"coast-round");
   action.title=title;
   action.setAttribute("aria-label",title+" · "+b.name);
   footer.append(action);
 }
 wrap.append(footer);
 return wrap;
}
export function folderPicker(records,redraw){
 const panel=el("dialog","coast-picker");panel.setAttribute("aria-label","Folder designs");
 const close=el("button","button","Done");close.onclick=()=>panel.close();
 panel.append(el("h2","","Folder designs"));
 records.forEach((b,i)=>{
  const select=el("select","",...designs.map(([name])=>new Option(name,name)));
  select.selectedIndex=saved({id:b.name,i:i%3});
  select.onchange=()=>{localStorage.setItem(key(b.name),select.value);redraw()};
  panel.append(el("label","",b.name,select));
 });
 panel.append(close);panel.onclose=()=>panel.remove();document.body.append(panel);panel.showModal();
}
