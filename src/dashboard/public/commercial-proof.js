import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure} from "./workspace-library.js";

const note=text=>el("p","ws-meta",text);
const usd=n=>n==null?"Unknown":"US$"+(n/100).toLocaleString("en-US",{minimumFractionDigits:2});
const aud=n=>n==null?"Unknown":"A$"+(n/100).toLocaleString("en-AU",{minimumFractionDigits:2});
const date=n=>n==null?"Unconfirmed":new Date(n).toLocaleString();
const count=n=>n==null?"Unknown":String(n);

function cohortView(c){
  return stack(note("Business · "+c.businessId+" · Trial · "+(c.trialId??"Unbound")),
    note("Source · "+(c.source||"Unknown")+" · Since · "+date(c.since)),
    note("Evidence · "+c.evidenceStrength),
    ...c.stages.map(s=>note(s.name+" · "+count(s.count))),
    note("Conversion · "+(c.conversion?c.conversion.paid+" paid / "+c.conversion.exposed+" exposed":"Unknown")),
    note("Effort · "+count(c.effort.minutes)+" min · Owner · "+count(c.effort.ownerMinutes)+" min · Elapsed · "+count(c.effort.elapsedMinutes)+" min"),
    note("Attributable costs · "+aud(c.costs.attributableCents)+" · Net receipts · "+aud(c.receipts.netCents)),
    note("Bottleneck · "+c.bottleneck.stage+" · "+c.bottleneck.reason),
    note("Next test · "+c.bottleneck.nextTest));
}

function readPanel(title,path,render){
  const content=stack(),message=note("");
  message.setAttribute("role","status");
  let loaded=false,loading=false;
  const panel=disclosure(title,content,message);
  async function load(){
    if(loading)return;
    loading=true;message.textContent="Loading…";
    try{
      const data=await get(path);
      content.replaceChildren(...render(data),button("Refresh",load));
      message.textContent="";loaded=true;
    }catch(error){message.textContent=error.message||"Records unavailable.";content.replaceChildren(button("Try again",load));}
    finally{loading=false;}
  }
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}

export function commercialProofPanels(){
  const funnel=readPanel("Acquisition funnel","/api/commercial-proof/funnel",data=>{
    if(data.availability!=="available")return [note("Funnel evidence unavailable.")];
    if(!data.cohorts.length)return [note("No recorded acquisition cohorts.")];
    return data.cohorts.map(c=>{
      const content=stack(cohortView(c)),message=note("");
      message.setAttribute("role","status");
      const panel=disclosure(c.businessId+" · "+(c.source||"Unknown source")+" · Trial "+(c.trialId??"Unbound"),content,message);
      let loading=false;
      panel.addEventListener("toggle",async()=>{
        if(!panel.open||loading)return;
        loading=true;
        try{
          const fresh=await get("/api/commercial-proof/funnel?businessId="+encodeURIComponent(c.businessId));
          const row=fresh.cohorts.find(r=>r.trialId===c.trialId && r.source===c.source);
          content.replaceChildren(row?cohortView(row):note("This cohort is no longer available."));
          message.textContent="";
        }catch(error){message.textContent=error.message||"Scoped evidence unavailable.";}
        finally{loading=false;}
      });
      return panel;
    });
  });
  const feasibility=readPanel("Revenue feasibility","/api/commercial-proof/feasibility",data=>{
    if(data.availability!=="available")return [note("Feasibility evidence unavailable.")];
    const heading=note("Target · "+usd(data.targetCents)+" · Deadline · "+date(data.deadline));
    if(!data.cohorts.length)return [heading,note("No acquisition cohorts available for a scenario.")];
    return [heading,note("Each cohort is a separate conditional scenario. Future purchases are not guaranteed."),
      ...data.cohorts.map(c=>{
        const s=c.scenario;
        const evidence=Object.entries(s.evidence).map(([key,e])=>
          note(key+" · "+(e?JSON.stringify(e.value)+" · "+e.source+" · "+date(e.observedAt):"Unconfirmed")));
        return disclosure(c.businessId+" · "+(c.source||"Unknown source"),
          note("Settled revenue · "+usd(s.settledCents)+" · Gap · "+usd(s.gapCents)),
          note("Required orders · "+count(s.requiredOrders)),
          note("Conditional scenario · "+usd(s.ceilingCents)+" · Orders · "+count(s.scenarioOrders)),
          note("Shortfall · "+usd(s.shortfallCents)+" · Limiting factor · "+s.limitingFactor),
          note("Unconditional future revenue · "+usd(s.unconditionalFutureCents)),
          note("Missing evidence · "+(s.missing.join(", ")||"None")),
          note("Next test · "+s.nextTest),...s.assumptions.map(note),disclosure("Scenario evidence",...evidence));
      })];
  });
  return [funnel,feasibility];
}
