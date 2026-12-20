import {agentAvatar,button,el,get,link,primary} from "./workspace-ui.js";
import {disclosure,icon,status} from "./workspace-library.js";
import {metricText} from "./workspace-dom.js";
import {duration} from "./portfolio-clock.js";
const root=document.querySelector("#lab");
const alert=document.querySelector("#lab-error");
const api="/api/portfolio-lab";
const money=c=>c==null?"Unverified":(c/100).toLocaleString("en-AU",{style:"currency",currency:"AUD",minimumFractionDigits:0});
const name=s=>s.charAt(0).toUpperCase()+s.slice(1);
const line=(label,value)=>el("div","lab-line",el("span","",label),el("strong","",value));
const group=(...nodes)=>el("div","lab-actions",...nodes);
const detail=(id,label,...content)=>{const node=disclosure(label,...content);node.dataset.detail=id;return node;};
const section=(label,...nodes)=>el("section","lab-group",el("h2","",label),...nodes);
let queued,mutating=false,working=false,signature="",failedCommand=null;
function act(action,label,fields={},main=false){
  const command={action,...fields};
  const b=button(label,()=>run({...command,id:crypto.randomUUID()}),main?primary:undefined);
  b.dataset.lab=action==="shop"?fields.detail.action:action;
  return b;
}
function orders(data){
  const names=new Map(data.shop.shops.map(s=>[s.id,s.name]));
  return data.shop.orders.slice().reverse().map(o=>{
    const buttons=group();
    const send=(action,label,args={})=>act("shop",label,{detail:{orderId:o.id,action,...args}},action!=="reverse");
    if(!data.operations.paused){
      if(o.status==="enquiry") buttons.append(send("approve","Approve quote",{termsHash:o.termsHash}));
      const stage=o.stages.find(s=>!s.released);
      if(o.status==="invoiced" && stage) buttons.append(send("settle","Match sample deposit",{
        reference:stage.reference,amountCents:stage.amountCents,creditId:"demo-"+stage.reference}));
      if(o.status==="settled" && stage) buttons.append(send("release","Release stage",{reference:stage.reference}));
    }
    const proof=data.statements.find(p=>p.orderId===o.id);
    if(proof) buttons.append(act("verify","Verify Owner receipt · "+money(proof.cents),{proof:proof.id},true));
    const meta=detail(o.id,"Order details",el("p","",o.terms),...o.stages.map(s=>el("div","",
      line(money(s.amountCents),s.reversed?"Reversed":s.released?"Released":s.creditId?"Matched":"Pending"),
      el("code","",s.reference),
      s.creditId&&!s.reversed?send("reverse","Reverse sample credit",{reference:s.reference,creditId:s.creditId}):null)));
    return el("article","lab-order",line(names.get(o.businessId)+" · "+name(o.status),money(o.totalCents)),
      el("small","",o.id.slice(0,8)+" · "+money(o.settledCents)+" received"),
      o.status==="enquiry"?el("p","",o.terms):null,buttons,meta);
  });
}
function teamReview(ops,orders){
  const record=ops.performance.find(p=>p.agentId==="analyst");
  const review=ops.retention.find(r=>r.performanceId===record?.id);
  const node=detail("review","Practice a handover",el("p","","Sample case · Analyst missed two of four checks."));
  const step=(label,action,fields)=>act("review",label,{detail:{action,...fields}});
  if(ops.paused)return node;
  if(!record)node.append(step("Score analyst","performance",{businessId:"audit",agentId:"analyst",role:"research",
    target:4,validatedFindings:2,quality:50,efficiency:75,reliability:50,learning:75,evidence:"Sample comparison missed two rows"}));
  else {
    node.append(line("Weighted score",record.score+" / 100"),el("p","",record.evidence));
    if(!review)node.append(step("Hear both sides","retention",{performanceId:record.id,managerId:"mira",diagnosis:"execution",
      defence:"Two rows had different units.",correction:"Normalise units before matching.",
      reassignment:"A second review still missed the rows.",recurrenceTest:"Match all four rows on the original lists."}));
    else {
      node.append(el("p","",review.defence+" "+review.reassignment));
      if(!review.finding)node.append(step("Request Judge review","review-dispute",{caseId:review.id,judgeId:"judge",
        upheld:true,evidence:"The source lists included both conversion factors."}));
      else {
        node.append(el("p","","Judge · "+review.finding.evidence));
        const decision={caseId:review.id,chiefId:"chief"};
        if(!review.decision){
          node.append(step("Keep and retrain","retain",{...decision,rationale:"Retest with a unit check."}));
          if(orders.some(o=>!["accepted","reversed","suppressed"].includes(o.status)))node.append(el("p","","Resolve open orders before transfer."));
          else node.append(step("Transfer to Reviewer","retire",{...decision,successorId:"reviewer",
            rationale:"Repeated error after reassignment.",handover:"Reviewer takes over the unit checks and original test."}));
        } else node.append(el("p","",review.decision.successorId?"Reviewer takes over.":"Analyst retained."),el("p","",review.correction+" "+review.recurrenceTest));
      }
    }
  }
  return node;
}
function render(data){
  const opened=[...root.querySelectorAll("details[open]")].map(d=>d.dataset.detail);
  const focused=root.contains(document.activeElement)?document.activeElement.dataset.lab:null;
  const {finance:f,operations:ops,authority:a}=data;
  const active=!!f.launch, m=a.mandate;
  const header=el("header","lab-header",el("div","",status("Private practice","neutral"),el("h1","","Portfolio")),
    active?act(ops.paused?"resume":"pause",ops.paused?"Resume":"Pause"):link("Single order","/rehearsal"));
  const intro=el("p","lab-intro",active?"Only sample orders and funds. Buyer pages open in a separate tab.":"Try two businesses with A$20 in sample funds. No live payments or messages.");
  const teams=(data.preview??a).teams.map(t=>{
    const shop=data.shop.shops.find(s=>s.id===t.businessId);
    const lead=el("div","lab-lead",agentAvatar({id:t.managerId,name:t.managerId}),
      el("div","",el("h3","",shop.name),el("small","",name(t.managerId)+" · Manager")));
    const open=link("View shop ↗",(data.origin||"")+shop.path,"button button-quiet");
    open.target="_blank";open.rel="noopener noreferrer";
    const received=data.shop.orders.filter(o=>o.businessId===t.businessId).reduce((sum,o)=>sum+o.settledCents,0);
    return el("article","lab-team",lead,el("p","",shop.offer+" · "+money(shop.totalCents)),
      detail(t.businessId,t.agentIds.length+" agent"+(t.agentIds.length===1?"":"s"),...t.agentIds.map(v=>line(name(v),"Agent")),
        line("Revenue",money(received)),line("Spent",money(t.spentCents))),active?open:null);
  });
  const key="archipelago.portfolioLab";
  const preference=button("",()=>{
    try{
      localStorage.setItem(key,localStorage.getItem(key)==="on"?"off":"on");
      updatePreference();
    }catch{alert.textContent="Clock preference unavailable";}
  });
  function updatePreference(){
    preference.textContent=localStorage.getItem(key)==="on"?"Hide clock on other pages":"Show clock on other pages";
  }
  try{if(!localStorage.getItem(key))localStorage.setItem(key,"on");updatePreference();}catch{preference.hidden=true;}
  const goals=section("Owner payouts",line("Remaining",money(f.clock.remainingCents)),
    ...f.clock.milestones.map((v,i)=>line(["Week 1","Month 1","Month 6","Year 1"][i],
      v.gapAtDeadlineCents?"Missed by "+money(v.gapAtDeadlineCents):v.remainingCents?money(v.targetCents):"Met")),
    detail("profit","3-month profit · "+money(f.profitGoal.targetCents),line("Fulfilled",money(f.profitGoal.earnedCents)),f.profitGoal.deadline?line("Due (UTC)",new Date(f.profitGoal.deadline).toISOString().slice(0,10)):null,f.profitGoal.gapAtDeadlineCents!==null?line("Gap at deadline",money(f.profitGoal.gapAtDeadlineCents)):null),active?act("advance","Advance one day"):null);
  goals.id="goals";
  if(f.clock.deadline)goals.append(line("Due (UTC)",new Date(f.clock.deadline).toISOString().slice(0,16).replace("T"," ")));
  if(f.receipts.length)goals.append(detail("receipts","Receipt history",...f.receipts.map(r=>
    line((r.reversedAt?"Reversed · ":"Verified · ")+new Date(r.at).toISOString().slice(0,10),money(r.cents)))));
  goals.append(preference);
  const budget=section("Shared budget",line("Available",money(m.availableCents)),line("Protected",money(m.protectedCents)),
    line("Reserved",money(m.reservedCents)),line("Spent",money(m.spentCents)));
  if(active){
    budget.append(detail("reserve","Change reserve",group(...[1000,1500,2000].map(c=>{
      const b=act("protect",money(c),{protectedCents:c,evidence:"Owner selected a sample reserve"});
      b.disabled=c===m.protectedCents||c+m.spentCents+m.reservedCents>m.fundsCents;return b;
    }))));
    for(const r of a.reservations.filter(r=>["reserved","unknown"].includes(r.status))){
      const settle=(status,label)=>act("settle",label,{effectId:r.effectId,status,evidence:"Sample expense "+status});
      budget.append(line(name(r.businessId)+" · "+r.status,money(r.amountCents)),
        group(settle("spent","Record cost"),settle("released","Release hold")));
    }
  }
  const results=el("div","lab-metrics",...[["Revenue",f.revenueCents],["Profit",f.profitCents],["Owner paid",f.clock.paidCents]]
    .map(([label,cents])=>el("div","",el("small","",label),el("strong","",metricText(money(cents))))));
  const main=el("div","lab-main",section("Chief of Staff",el("div","lab-teams",...teams)));
  const side=el("aside","lab-side",budget,goals);
  if(!active)main.append(section("Review launch",el("p","","Move two fictional teams under one Chief. The sample week starts when you launch."),
    act("launch","Launch practice",{confirmed:true,digest:data.preview.digest},true)));
  else {
    const list=orders(data);
    main.append(section("Orders",...(list.length?list:[el("p","","Open a shop and request a quote. Come back here to approve it.") ])));
    const hearing=ops.cases.at(-1);
    const judge=section("Judge",el("p","",hearing?.rationale??"Compare two funding requests before reserving money."));
    if(hearing){
      for(const p of hearing.proposals) judge.append(detail("case-"+p.businessId,name(p.managerId)+" · "+money(p.requestCents),
        el("p","",p.argument),el("p","","Challenge · "+p.challenge),el("p","","Response · "+p.response),el("p","",p.stop),line("Score",p.score.toFixed(1))));
      const winner=hearing.proposals.find(p=>p.businessId===hearing.winner);
      if(winner&&!a.reservations.some(r=>r.effectId===hearing.id)&&!ops.paused)
        judge.append(act("reserve","Reserve "+money(winner.requestCents),{hearing:hearing.id,confirmed:true},true));
    }else if(!ops.paused) judge.append(act("hearing","Compare requests"));
    main.append(judge);
    const performance=section("Team review");
    for(const team of a.teams){
      const result=ops.experiments.findLast(e=>e.businessId===team.businessId);
      if(result) performance.append(line(name(team.managerId)+" · "+result.enquiries+" enquiries",money(result.netCents)+" net"));
    }
    if(!ops.experiments.length)performance.append(el("p","","Daily results appear after the first enquiry and a full day."));
    if(ops.selection?.focus.length)performance.append(line("Focus",ops.selection.focus.map(name).join(", ")));
    if(ops.selection?.inconclusive.length)performance.append(line("Needs evidence",ops.selection.inconclusive.map(name).join(", ")));
    if(ops.selection?.keep.length)performance.append(line("Keep",ops.selection.keep.map(name).join(", ")));
    performance.append(teamReview(ops,data.shop.orders));
    main.append(performance);
    side.append(section("Reviews",...ops.recoveries.map(r=>el("p","",(r.metric==="profit"?"Profit missed by ":"Missed by ")+money(r.gapCents)+". "+r.plan)),
      detail("schedule",ops.paused?"Paused":"Schedule",...ops.reviews.map(r=>line(name(r.name),duration(r.nextAt-f.now))))));
    side.append(section("Earnings",line("Pending delivery",money(f.pendingCents)),line("Growth",money(f.growthCents)),line("Extra reserve",money(f.reserveCents)),line("Shortfall",money(f.shortfallCents))));
  }
  root.replaceChildren(header,intro,results,el("div","lab-layout",main,side));
  root.dataset.ready=String(active);root.dataset.paused=String(ops.paused);
  for(const node of root.querySelectorAll("details"))node.open=opened.includes(node.dataset.detail);
  if(focused) root.querySelector('[data-lab="'+focused+'"]')?.focus({preventScroll:true});
}
async function run(command){
  if(working){if(command && !mutating && !queued)queued=command;return;}
  mutating=!!command;working=true;root.setAttribute("aria-busy","true");
  try{
    const data=await get(api,command?{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}:undefined);
    if(!data.finance)throw Error("Practice unavailable");
    window.dispatchEvent(new CustomEvent("practice-clock",{detail:data.finance}));
    const next=JSON.stringify([data.finance.launch,data.finance.clock,data.authority,data.operations,data.shop,data.statements,data.origin]);
    if(next!==signature){render(data);signature=next;}
    if(command||!failedCommand){failedCommand=null;alert.replaceChildren();}

  }catch(e){
    if(command)failedCommand=command;
    if(!signature)root.textContent="Portfolio unavailable";
    alert.replaceChildren(el("span","",e.message),button("Retry",()=>run(failedCommand??{action:"open"})));
  }finally{
    mutating=false;working=false;root.setAttribute("aria-busy","false");
    if(queued){const next=queued;queued=null;void run(next);}
  }
}
document.title="Portfolio · Mako";
void run({action:"open"});
setInterval(()=>{if(!document.hidden)void run();},2500);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)void run();});
