import {el,get,button} from "./workspace-ui.js";
import {stack,disclosure,field} from "./workspace-library.js";

const usd=n=>n==null?"Unknown":"US$"+(n/100).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
const aud=n=>n==null?"Unknown":"A$"+(n/100).toLocaleString("en-AU",{minimumFractionDigits:2,maximumFractionDigits:2});
const utc=n=>n==null?"Unknown":new Date(n).toISOString().replace("T"," ").replace(".000Z"," UTC");
const note=t=>el("p","ws-meta",t);

export function portfolioScoreboard(){
  const content=stack(), status=note("");
  status.setAttribute("role","status");
  const panel=disclosure("Portfolio financial scoreboard",content);
  let loaded=false,loading=false;
  async function load(){
    if(loading)return;
    loading=true;
    try{
      const data=await get("/api/portfolio-scoreboard");
      const b=data.bank,e=data.economics;
      const form=el("form","ws-stack-small");
      const specs=[
        ["Statement reference","evidence","text"],["Statement time (local)","at","datetime-local"],
        ["Opening funds (USD cents)","openingCents","number"],["Outside inflows (USD cents)","outsideInCents","number"],
        ["Outside outflows (USD cents)","outsideOutCents","number"],["Withdrawals (USD cents)","withdrawalsCents","number"],
        ["Outstanding obligations (USD cents)","obligationsCents","number"],["Mako debits (USD cents)","makoDebitsCents","number"],
        ["Closing balance (USD cents)","balanceCents","number"],["Matched credits as JSON [{reference,netCents}]","credits","text"]
      ];
      for(const [label,name,type] of specs){
        const wrap=field(label,{type});
        const input=wrap.querySelector("input");
        input.name=name;input.required=true;input.autocomplete="off";
        if(type==="number"){input.min="0";input.step="1";}
        if(name==="credits")input.value="[]";
        form.append(wrap);
      }
      const check=el("input");check.type="checkbox";check.required=true;
      const submit=el("button","ws-button","Record statement reconciliation");submit.type="submit";
      form.append(el("label","",check," I confirm this statement and its complete classification."),submit);
      form.addEventListener("submit",async ev=>{
        ev.preventDefault();submit.disabled=true;
        try{
          const values=new FormData(form);
          const body={evidence:values.get("evidence"),at:new Date(String(values.get("at"))).getTime(),
            credits:JSON.parse(String(values.get("credits"))),supersedes:b.id,approved:check.checked};
          for(const [,name,type] of specs)if(type==="number")body[name]=Number(values.get(name));
          await get("/api/portfolio-scoreboard/bank-evidence",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
            headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
          await loadAfterSave();
          status.textContent="Statement reconciliation recorded.";
        }catch(error){status.textContent=error.message||"Couldn’t record statement.";}
        finally{submit.disabled=false;}
      });
      const independence=data.independenceReview.map(({reference,previousId})=>{
        const form=el("form","ws-stack-small");
        for(const [label,name] of [["Buyer legal identifier","buyerIdentity"],["Independent buyer evidence","evidence"]]){
          const wrap=field(label);const input=wrap.querySelector("input");
          input.name=name;input.required=true;form.append(wrap);
        }
        const check=el("input");check.type="checkbox";check.required=true;
        const submit=el("button","button button-quiet","Confirm independent buyer");submit.type="submit";
        form.append(el("label","",check," I verified this buyer is independent of the seller."),submit);
        form.addEventListener("submit",async ev=>{
          ev.preventDefault();submit.disabled=true;
          try{
            const values=new FormData(form);
            await get("/api/portfolio-scoreboard/independence",{method:"POST",mode:"cors",referrerPolicy:"same-origin",
              headers:{"Content-Type":"application/json"},body:JSON.stringify({reference,previousId,
                supersedes:previousId,buyerIdentity:values.get("buyerIdentity"),evidence:values.get("evidence"),
                independent:true,approved:check.checked})});
            await load();status.textContent="Buyer independence recorded.";
          }catch(error){status.textContent=error.message||"Couldn’t record buyer evidence.";}
          finally{submit.disabled=false;}
        });
        return disclosure("Review buyer independence · "+reference,form);
      });
      content.replaceChildren(
        note(data.launch==null?"Commercial launch has not started.":"Commercial launch · "+utc(data.launch)),
        ...data.milestones.map(m=>stack(el("h3","","Day "+m.days+" · "+usd(m.targetCents)),
          note(utc(m.deadline)+" · "+m.status),note("Original at cutoff · "+usd(m.originalCents)),
          note("Corrected · "+usd(m.correctedCents)+" · Gap · "+usd(m.gapCents)))),
        el("h3","","Customer payments"),note("USD net · "+usd(data.customer.netCents)+" · Refunds · "+usd(data.customer.refundedCents)+" · Reversals · "+usd(data.customer.reversedCents)),
        el("h3","","Separate AUD accounting"),note("Customer net · "+aud(data.audCustomerNetCents)),note("Order contribution · "+aud(e.orderContributionCents)),
        note("Profit · "+aud(e.profitCents)),note("Verified Owner payouts · "+aud(e.ownerPayoutCents)),
        note("Reconciliation · "+utc(e.reconciledAt)+" · Conservative AUD cents per USD · "+(e.usdRateCents??"Unknown")),
        el("h3","","USD bank evidence"),note(b.source==="unknown"?"Bank balance unknown.":"Owner-attested statement · "+utc(b.at)),
        b.requiresReview?note("Later payment evidence changed. Review this historical statement before relying on its attribution."):null,
        note("Balance · "+usd(b.balanceCents)+" · Opening funds · "+usd(b.openingCents)),
        note("Outside inflows · "+usd(b.outsideInCents)+" · Outside outflows · "+usd(b.outsideOutCents)),
        note("Withdrawals · "+usd(b.withdrawalsCents)+" · Obligations · "+usd(b.obligationsCents)),
        note("Net Mako movement since opening · "+usd(b.makoAttributionCents)),
        note("Day 365 bank balance goal · "+usd(data.bankGoal.targetCents)+" · Balance gap · "+usd(data.bankGoal.balanceGapCents)),
        note("Customer receipts and outside funds do not establish an Owner payout or Mako bank attribution."),
        note("Evidence requiring review · "+data.reviewCount),...independence,
        disclosure("Record a USD bank statement",note("Enter a complete statement reconciliation. Credits must match verified customer payments after known fees. This records an Owner attestation and cannot move funds."),form),
        button("Refresh scoreboard",load),status);
      loaded=true;
    }catch(error){status.textContent="Couldn’t read the scoreboard. "+(error.message||"Try again.");content.replaceChildren(status,button("Try again",load));}
    finally{loading=false;}
  }
  async function loadAfterSave(){await load();}
  panel.addEventListener("toggle",()=>{if(panel.open&&!loaded)void load();});
  return panel;
}
