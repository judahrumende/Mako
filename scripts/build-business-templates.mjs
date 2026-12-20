import {writeFileSync} from "node:fs";
import {businessTemplates,renderBusinessPlan} from "../src/commerce/business-templates.ts";
import {fulfilService,verifyService} from "../src/commerce/service-catalog.ts";
const entries=businessTemplates.map(t=>renderBusinessPlan({template:t.id,brand:"Your Brand"})).sort((a,b)=>a.mode.localeCompare(b.mode));
const examples=Object.fromEntries(entries.filter(p=>p.example).map(p=>{
  const file=fulfilService(p.template,p.example);
  if(!verifyService(p.template,p.example,file))throw Error("Unverified example "+p.template);
  return [p.template,file];
}));
if(Object.keys(examples).length!==50)throw Error("Expected all 50 products");
function printable(p){
  const list=items=>items.map((s,i)=>(i+1)+". "+s).join("\n");
  return ["## "+p.business,p.template+" · "+p.mode,p.offer,p.terms+" · "+p.price,
    ...(p.launch?["### Launch checklist",list(p.launch),"### Example input","    "+p.example.replaceAll("\n","\n    "),p.expansion]:[]),
    "### Prepare",list(p.preparation),...Object.entries(p.plans).map(([stage,s])=>"### Plan "+stage+"\n\n"+s.when+" "+s.action+" "+s.measure),
    "### Handoff",list(p.handoff),"### Records",list(p.records),p.isolation,p.research?"[Research reference]("+p.research+")":""].join("\n\n").trim();
}
const guide="Choose a model and replace Your Brand. Audience, market and voice are optional. Download a sample to check the actual offer. Save through the Chief in authorised work. Approve only the downloads and prices you intend to sell in Settings. Marketplace publishing and ongoing hosted services require separate setup. Previewing or saving creates no orders or spending authority. For supported services, use an exact [Brand] prefix on the qualified enquiry to route it. Untagged leads follow ordinary discovery. One seller, bank and shared limits remain in place. The experiments below are proposed tests. Existing approval and stop rules take priority.";
writeFileSync("docs/business-templates.md","# Archipelago business plans\n\n"+guide+"\n\n"+entries.map(printable).join("\n\n---\n\n")+"\n");
writeFileSync("docs/business-templates.html",`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Business plans · Archipelago</title>
<style>
*{box-sizing:border-box}body{--bg:#fff;--fg:#181919;--line:#dedfdf;--muted:#626667;--soft:#f5f6f5;margin:auto;max-width:1170px;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui;overflow-wrap:anywhere;padding:32px}
@media(prefers-color-scheme:dark){body{--bg:#151616;--fg:#f4f5f4;--line:#393b3b;--muted:#acb2b1;--soft:#212323;color-scheme:dark}}
header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:18px}
main{display:grid;grid-template-columns:290px minmax(0,1fr);gap:7%;margin-top:36px}article{max-width:700px}
h1{font-size:clamp(29px,4vw,42px);letter-spacing:-.045em;line-height:1.1;margin:14px 0}
h2{font-size:21px;letter-spacing:-.03em;margin:30px 0 12px}
small,label,summary{color:var(--muted);font-size:14px}label{display:block;margin-bottom:14px}
input,select,button{border:1px solid var(--line);background:var(--bg);color:inherit;font:inherit;border-radius:11px;padding:11px;width:100%;margin-top:5px}
input,select{color:var(--fg);font-size:16px}button,summary{cursor:pointer}button:hover{opacity:.82}
#copy{background:var(--fg);color:var(--bg);border-color:transparent}section{background:var(--soft);border-radius:18px;padding:18px 22px;margin:10px 0}
section p{margin:8px 0}li{margin-bottom:10px}ol{padding-left:22px}a{color:inherit}summary{margin-top:20px}aside{min-width:0}#prompt{font-size:14px}
@media(max-width:770px){main{display:block;margin-top:22px}body{padding:20px}article{margin-top:34px}header small{font-size:12px}}
@media print{aside,header{display:none}main{display:block}section{break-inside:avoid}}
</style>
<header><strong>Archipelago</strong><small>57 business plans</small></header>
<main><aside>
<label>Find a business<input id="query" type="search" placeholder="Search all plans"></label>
<label>Template<select id="choice"></select></label>
<label>Brand<input id="brand" placeholder="Your Brand" maxlength="90"></label>
<details><summary>Customise audience and tone</summary>
<label>Audience<input id="audience" maxlength="90"></label><label>Market<input id="market" maxlength="90"></label><label>Voice<input id="voice" maxlength="90"></label></details>
<p id="prompt"></p><button id="copy">Copy Chief request</button><button id="download">Download plan</button><button id="example" hidden>Download sample</button>
<details><summary>How to use these plans</summary><p>${guide}</p></details></aside>
<article id="plan"></article></main>
<script>
const entries=${JSON.stringify(entries).replaceAll("<","\\u003c")};
${printable.toString()}
const examples=${JSON.stringify(examples).replaceAll("<","\\u003c")};
const get=id=>document.getElementById(id),choice=get("choice"),plan=get("plan");
let current;
function draw(){
 plan.replaceChildren();
 const add=(tag,text,parent=plan)=>{const el=document.createElement(tag);el.textContent=text;parent.append(el);return el};
 const base=entries.find(t=>t.template===choice.value);
 const fields=["brand","market","audience","voice"];
 const valid=fields.every(k=>!get(k).value.trim()||/^[\\p{L}\\p{N}][\\p{L}\\p{N} .&'’(),+\\-]{0,89}$/u.test(get(k).value.trim()));
 get("copy").disabled=get("download").disabled=!base||!valid;
 get("copy").textContent="Copy Chief request";
 get("prompt").textContent="";get("example").hidden=true;
 if(!base||!valid)return add("p",base?"Use short plain labels starting with a letter or number.":"No matches. Try another search.");
 const p=current=JSON.parse(JSON.stringify(base));
 for(const k of fields){get(k).placeholder=base[k];p[k]=get(k).value.trim()||base[k]}
 p.offer=p.brand+" offers "+p.audience+" in "+p.market+" "+base.offer.slice((base.brand+" offers "+base.audience+" in "+base.market+" ").length);
 p.preparation[1]=base.preparation[1].replace(base.audience,p.audience);
 p.preparation[2]=base.preparation[2].replace(base.voice,p.voice);
 get("prompt").textContent=(get("brand").value.trim()?"Save":"Preview")+" a private business_plan using "+JSON.stringify({template:p.template,brand:p.brand,audience:p.audience,market:p.market,voice:p.voice})+". Return the plan and any saved ID. No launch, messages or spend.";
 add("small",p.mode);add("h1",p.business);add("p",p.offer);add("strong",p.price);add("p",p.terms);
 const list=(title,items)=>{add("h2",title);const ol=add("ol","");items.forEach(x=>add("li",x,ol))};
 if(p.launch){
   get("example").hidden=false;
   list("Launch checklist",p.launch);
   add("h2","Example input");add("pre",p.example).style.whiteSpace="pre-wrap";
   add("small",p.expansion);
 }
 list("Prepare",p.preparation);
 add("h2","Decision plan");
 for(const [key,s] of Object.entries(p.plans)){const box=add("section","");add("strong","Plan "+key,box);add("p",s.when,box);add("p",s.action,box);add("small",s.measure,box)}
 list("Handoff",p.handoff);list("Records",p.records);add("p",p.isolation);
 if(p.research){const a=add("a","Research reference");a.href=p.research;a.rel="noreferrer"}
}
function filter(){
 const prior=choice.value;choice.replaceChildren();
 for(const t of entries)if((t.business+" "+t.template+" "+t.audience).toLowerCase().includes(get("query").value.toLowerCase().trim()))choice.add(new Option(t.business,t.template));
 if([...choice.options].some(o=>o.value===prior))choice.value=prior;else get("audience").value="";
 draw();
}
choice.onchange=()=>{get("audience").value="";draw()};
get("query").oninput=filter;
for(const id of ["brand","audience","market","voice"])get(id).oninput=draw;
get("copy").onclick=async()=>{try{await navigator.clipboard.writeText(get("prompt").textContent);get("copy").textContent="Copied"}catch{const range=document.createRange();range.selectNodeContents(get("prompt"));const sel=getSelection();sel.removeAllRanges();sel.addRange(range);get("copy").textContent="Selected · copy manually"}};
get("example").onclick=()=>{
 const file=examples[current.template],a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([file.content],{type:file.mime}));
 a.download="sample-"+file.filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
};
get("download").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([printable(current)],{type:"text/markdown"}));a.download=current.brand+"-"+current.template+".md";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};
filter();
</script></html>`);

const rows=entries.filter(p=>p.launch).map(p=>{
  const file=examples[p.template];
  return ["`"+p.template+"`",p.business,p.price.split(" ")[0],file.filename,p.scope].map(s=>s.replaceAll("|","\\|")).join(" | ");
});
writeFileSync("docs/download-offers.md",[
  "# The 50 direct download offers",
  "",
  "Use the [interactive planner](business-templates.html) for a sample and [setup instructions](commercial-operation.md#start-a-download-offer) for a real sale. Each row covers a one-off file. Prices are proposed AUD amounts. The original research title describes the broader opportunity. Third-party publishing, subscriptions, sponsorships and physical fulfilment are outside these quotes.",
  "",
  "The public buyer path is `/services/<id>` on the isolated buyer domain. Use `/api/commercial-operation/example/<id>` on the local owner dashboard to inspect a sample.",
  "",
  "ID | Original research | Proposed | File | What the buyer gets",
  "--- | --- | ---: | --- | ---",...rows,""
].join("\n"));

// Distribute only deterministic samples and plan text. Do not include any fleet
// paths, credentials, order material, addresses or production state.
if(process.argv.includes("--kits")){
  const {mkdtempSync,mkdirSync,rmSync,renameSync}=await import("node:fs");
  const {execFileSync}=await import("node:child_process");
  const {resolve,join}=await import("node:path");
  const root=mkdtempSync(resolve("docs/.launch-kits-"));
  try{
    const folder=join(root,"Archipelago");
    mkdirSync(folder);
    writeFileSync(join(folder,"START.md"),[
      "# Archipelago · 50 download offers",
      guide,
      "Every file named sample uses demonstration input. Open HTML in your browser and SVG in a compatible viewer. Print the colouring book using A4 with browser headers and footers off. Check each output before approving an offer.",
      "The templates in this kit describe local downloads. No accounts are connected and no customer has placed an order through this kit.",
      ...rows.map((r,i)=>String(i+1)+". "+r.split(" | ").slice(0,2).join(" · "))
    ].join("\n\n")+"\n");
    for(const p of entries.filter(p=>p.launch)){
      const path=join(folder,p.template),file=examples[p.template];
      mkdirSync(path);
      writeFileSync(join(path,"plan.md"),printable(p)+"\n");
      writeFileSync(join(path,"example-input.txt"),p.example);
      writeFileSync(join(path,"sample-"+file.filename),file.content);
    }
    execFileSync("zip",["-q","-X","-r","kits.zip","Archipelago"],{cwd:root});
    renameSync(join(root,"kits.zip"),resolve("docs/business-samples.zip"));
  }finally{rmSync(root,{recursive:true,force:true});}
}
