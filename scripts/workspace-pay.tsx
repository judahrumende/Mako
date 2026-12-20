// Adapted from the supplied Send money (SevenUI, Oğuzhan Yılmaz, MIT,
// useui/sevenui 54cd80d) and Wallet Card (BeUI, Saurabh Chauhan, MIT,
// starc007/ui-components 9f19813). See pay-sources.md.
import { useEffect, useId, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { ArrowDownLeft, ArrowUpRight, ArrowLeft, Eye, EyeOff, Plus, ReceiptText, ChevronRight, BadgeCheck, Wallet } from "lucide-react";
import { ContactlessPayment, PaymentCardFace, type PaymentCard } from "../design-reference/library/react/checkout/components/ContactlessPayment";
import { CheckoutStatus } from "../design-reference/library/react/checkout/CheckoutStatus";
import { Figure } from "./workspace-figures";
import "./workspace-pay.css";

type Kind = "deposit" | "allocate";
type Card = {holder:string; last4:string};
type Entry = {id:string; kind:Kind; at:number; amount:number; recipient:string; detail:string; balance:number; seed:number; last4:string};
type Hosted = {mode:"live"|"test"; saved?:{brand:string;last4:string};pending?:{status:"open"|"captured";amount:number;id:string}};
type Snapshot = {hosted:Hosted|null;balance:number; version:string|null; entries:Entry[]; card:Card|null; chief:string|null; seedCents:number; availableCents:number};
type Intent = {checkoutId?:string;kind:Kind; amount:string; id:string; detail:string; version:string|null; seed:number; recipient:string|null; settled:boolean; confirmed:true};
const quickAmounts = [20,50,100];
const NOTE_LIMIT = 60;
const format = {style:"currency", currency:"AUD"} as const;
const formatMoney = (value:number) => (value/100).toLocaleString("en-AU", format);
const stamp = (at:number) => new Date(at).toLocaleString("en-AU",{day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit"});
const makeCard = (card:Card):PaymentCard => ({id:"owner", label:"Budget card", network:"workspace", surfaceClassName:"pay-plastic", ink:"light", ...card});
async function api(body?:object) {
  const response = await fetch("/api/pay-wallet", { cache:"no-store", keepalive:!body, signal:AbortSignal.timeout(12000),
    ...(body && {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function WalletCard({data,holder,choose}:{data:Snapshot;holder:string;choose:(kind:Kind)=>void}) {
  const [balanceHidden,setBalanceHidden]=useState(false);
  const shownBalance = <Figure value={data.balance/100} locale="en-AU" format={format}/>;
  return <div className="pay-wallet">
    <div className="pay-label">Wallet · AUD <button className="pay-small" type="button"
      aria-label={balanceHidden?"Show balance":"Hide balance"} onClick={()=>setBalanceHidden(v=>!v)}>
      {balanceHidden?<EyeOff/>:<Eye/>}</button></div>
    <div className="pay-total">{balanceHidden ? "••••••" : shownBalance}</div>
    <div className="owner-checkout"><PaymentCardFace card={makeCard(data.card ?? {holder:holder || "Your name",last4:"••••"})}/></div>
    {data.card && <div className="pay-actions">
      <button onClick={()=>choose("deposit")}><Plus/>Add money</button>
      <button onClick={()=>choose("allocate")}><ArrowUpRight/>Pay Chief</button>
    </div>}
  </div>;
}

function Pay({host}:{host:HTMLElement}) {
  const [data,setData]=useState<Snapshot|null>(null);
  const [holder,setHolder]=useState("");
  const [kind,setKind]=useState<Kind>("deposit");
  const [amount,setAmount]=useState("");
  const [note,setNote]=useState("");
  const [settled,setSettled]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [offline,setOffline]=useState(false);
  const [intent,setIntent]=useState<Intent|null>(null);
  const [useCard,setUseCard]=useState(false);
  const [message,setMessage]=useState("");
  const [receipt,setReceipt]=useState<Entry|null>(null);
  const lock=useRef(false);
  const revision=useRef(0);
  const amountId=useId(),noteId=useId(),amountHintId=useId();
  const root=useRef<HTMLDivElement>(null);
  const initial=useRef(true);
  async function refresh() {
    const current=++revision.current;
    try {
      const next:Snapshot=await api();
      if(current!==revision.current)return;
      if(initial.current){initial.current=false;setKind(next.balance?"allocate":"deposit");}
      setData(next);setOffline(false);
    } catch { if(current===revision.current)setOffline(true); }
  }
  useEffect(()=>{
    const main=host.closest("main");
    const update=()=>{if(!document.hidden && host.getRootNode()===document && !lock.current)void refresh();};
    void refresh();
    const timer=setInterval(update,2500);
    main?.addEventListener("workspace:activate",update);
    document.addEventListener("visibilitychange",update);
    return ()=>{clearInterval(timer);main?.removeEventListener("workspace:activate",update);document.removeEventListener("visibilitychange",update);};
  },[]);
  function choose(next:Kind) {
    if(lock.current)return;
    setUseCard(false);setMessage("");setKind(next);setNote("");setAmount("");setSettled(false);setError("");setIntent(null);setReceipt(null);
  }
  async function provider(kind:"setup-card"|"fund-card"|"check-card", expire=false) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");setMessage("");
    try {
      const result=await api({kind,confirmed:true,id:data?.hosted?.pending?.id,amount:intent?.amount,expire});
      if(result.url && new URL(result.url).origin==="https://checkout.stripe.com"){
        if(host.getRootNode()===document) location.assign(result.url);
        return;
      }
      setMessage(result.status==="tested"?"Test payment verified. Wallet unchanged.":result.status==="saved"?
        "Card saved with Stripe.":result.status==="expired"?"Checkout cancelled.":"Payment captured. Wait for settlement.");
    } catch(e) {setError(e instanceof Error?e.message:"Check your pending session.");}
    finally {
      await refresh();setIntent(null);setUseCard(false);
      lock.current=false;setBusy(false);
    }
  }
  async function submit(body:Intent|{kind:"issue";holder:string}) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");
    try {
      const result=await api(body);
      if(result.receipt){setReceipt(result.receipt);setIntent(null);}
      await refresh();
    } catch(e) {
      setError(e instanceof Error?e.message:"Check receipts before retrying.");
      await refresh();
    } finally {lock.current=false;setBusy(false);}
  }
  if(!data)return <p role="status">{offline?<button onClick={refresh}>Wallet unavailable · Retry</button>:"Opening wallet…"}</p>;
  const {hosted}=data;
  const pending=hosted?.pending;
  const captured=pending?.status==="captured"?pending:null;
  const fundingCard=useCard&&hosted?.saved;
  const deposit=kind==="deposit";
  const value=Number.parseFloat(amount)||0;
  const overBalance=!deposit && Math.round(value*100)>data.balance;
  const canSend=/^\d{1,7}(\.\d{1,2})?$/.test(amount)&&value>0&&value<=1000000&&!overBalance&&!offline&&
    (deposit?fundingCard?value>=0.5:settled&&!!note.trim()&&(!captured||Math.round(value*100)<=captured.amount):!!data.chief);
  const price=formatMoney(Math.round(value*100));
  const title=deposit?"Add money":"Pay Chief";
  const label=deposit?"Owner wallet":data.chief||"Chief of Staff";
  function reveal() {
    if(host.getRootNode()===document) root.current?.scrollIntoView({block:"start",behavior:"instant"});
  }
  return <div ref={root} className="pay-view">
    <header><h1>Pay</h1><span>Chief budget <strong>{formatMoney(data.seedCents)}</strong></span></header>
    {message&&<p role="status">{message}</p>}
    {offline&&<p role="alert">Wallet offline. Showing last confirmed totals.</p>}
    <div className="pay-layout">
      <section className="pay-left">
      {receipt ? <div className="owner-checkout owner-receipt">
        <CheckoutStatus key={receipt.id} printable plan={receipt.kind==="deposit"?"Funds recorded":"Budget allocated"} billing={receipt.recipient}
          logo={<Wallet size={20}/>} price={formatMoney(receipt.amount)} card={"Budget card •••• "+receipt.last4}
          record={{id:receipt.id.slice(0,8).toUpperCase(),time:stamp(receipt.at),detail:receipt.detail,label:"Amount",disclaimer:"Local record · No bank charge"}}
          onHome={()=>choose(data.balance?"allocate":"deposit")}/>
      </div> : intent && data.card ? <div className="owner-checkout">
        <ContactlessPayment cards={[fundingCard ? {...makeCard(data.card),last4:fundingCard.last4,label:fundingCard.brand.toUpperCase()} : makeCard(data.card)]} plan={intent.recipient||"Owner wallet"} price={price}
          note="AUD" hint={deposit?"Tap the card or drag it to the reader":"Tap to allocate "+price+" to "+intent.recipient} confirmation={{submitOnTap:!deposit,busy,submit:()=>fundingCard?provider("fund-card"):submit(intent),cancel:()=>{setIntent(null);setError("");},
            action:fundingCard?"Checkout":deposit?"Record":"Allocate",text:fundingCard?"Continue to Stripe to approve this "+hosted?.mode+" payment.":deposit?"Already set aside · No card charge":"Increases the shared operating budget. No card charge."}}/>
      </div> : <WalletCard data={data} holder={holder} choose={choose}/>}
      </section>
      <section className="pay-right">
      {receipt ? <div className="pay-stack"><BadgeCheck className="pay-check"/><h2>{receipt.kind==="deposit"?"Funds recorded":"Budget updated"}</h2>
        <p>{stamp(receipt.at)}</p><div className="pay-recipient">Wallet after <strong>{formatMoney(receipt.balance)}</strong></div>
        <div className="pay-recipient">Chief budget after <strong>{formatMoney(receipt.seed)}</strong></div>
        <button className="pay-primary" onClick={()=>choose(data.balance?"allocate":"deposit")}>{data.balance?"Pay Chief":"Add money"}<ChevronRight/></button>
      </div> : !data.card ? <form className="pay-stack" onSubmit={e=>{e.preventDefault();void submit({kind:"issue",holder});}}>
        <h2>Create a budget card</h2>
        <p>Set aside funds and allocate them to your Chief. This digital card works inside Mako.</p>
        <label>Name on card<input value={holder} autoComplete="name" required minLength={2} maxLength={36}
          placeholder="Your name" onChange={e=>setHolder(e.target.value.replace(/[^\p{L}\p{M} .’'-]/gu,""))}/></label>
        <button className="pay-primary" disabled={busy||holder.trim().length<2||offline}>Create card <ChevronRight/></button>
        <small>{hosted?"Link your bank card in Add money after setup.":"Manual funding · Bank card processing isn’t connected."}</small>
      </form> : pending?.status==="open" ? <div className="pay-stack">
        <h2>{pending.amount?"Payment pending":"Card setup"}</h2>
        <p>Check your {hosted?.mode} Stripe session. Incomplete sessions reopen for confirmation.</p>
        <button className="pay-primary" disabled={busy} onClick={()=>provider("check-card")}>Check status</button>
        <button disabled={busy} onClick={()=>provider("check-card",true)}>Cancel checkout</button>
      </div> : intent ? <div className="pay-stack">
        <button className="pay-back" disabled={busy} onClick={()=>{setIntent(null);setError("");}}><ArrowLeft/>Edit</button>
        <h2>{title}</h2><div className="pay-total">{price}</div><div className="pay-recipient">{label}</div>
        {intent.detail && <p>{intent.detail}</p>}<p>{fundingCard?"Final approval happens on Stripe. Only a confirmed bank settlement can be recorded in this wallet.":deposit?"Confirm money you’ve already set aside.":"Tap the card to allocate from your wallet. No bank charge."}</p>
      </div> : <form className="pay-stack" onSubmit={e=>{
        e.preventDefault();
        if(!canSend)return;
        setIntent({id:crypto.randomUUID(),checkoutId:deposit?captured?.id:undefined,kind,amount,detail:note.trim(),version:data.version,seed:data.seedCents,recipient:deposit?null:data.chief,settled,confirmed:true});
        setError("");reveal();
      }}>
        <h2>{title}</h2>
        <div className="pay-recipient">{deposit?<Wallet/>:<BadgeCheck/>} {label} <small>{deposit?fundingCard?"Stripe":"Manual":"Chief of Staff"}</small></div>
        {!deposit&&!data.chief&&<a href="/agents/new">Set up your Chief</a>}
        {deposit && hosted && !captured && (hosted.saved ? <div className="pay-quick">
          <button type="button" aria-pressed={!useCard} onClick={()=>setUseCard(false)}>Manual</button>
          <button type="button" aria-pressed={useCard} onClick={()=>setUseCard(true)}>{hosted.saved.brand} •• {hosted.saved.last4} · {hosted.mode}</button>
        </div> : <button type="button" disabled={busy} onClick={()=>provider("setup-card")}>Save a card on Stripe · {hosted.mode}</button>)}
        {deposit && captured && <p>{formatMoney(captured.amount)} captured. Enter the net deposit only after it reaches your bank.</p>}
        <label htmlFor={amountId}>Amount</label>
        <div className="pay-amount"><span>$</span><input id={amountId} inputMode="decimal" value={amount} required placeholder="0.00" aria-describedby={amountHintId}
          onChange={e=>{const next=e.target.value.replace(/[^\d.]/g,"");if(/^\d{0,7}(\.\d{0,2})?$/.test(next))setAmount(next);}}/><small>AUD</small></div>
        <div className="pay-quick">{quickAmounts.map(n=><button type="button" key={n} aria-pressed={value===n} onClick={()=>setAmount(String(n))}>${n}</button>)}</div>
        <small id={amountHintId}>{fundingCard?hosted?.mode==="test"?"Test checkout · No funds added":"Stripe Checkout · A$0.50 minimum":deposit?"Only record new funds outside the current budget.":overBalance?"Not enough funds in your wallet.":"Available · "+formatMoney(data.balance)}</small>
        {!fundingCard&&<><label htmlFor={noteId}>{deposit?"Deposit reference":"Note · optional"}<input id={noteId} value={note} maxLength={NOTE_LIMIT} required={deposit}
          placeholder={deposit?"Unique bank reference":"What’s it for?"} onChange={e=>setNote(e.target.value)}/></label>
        {deposit&&<label className="pay-confirm"><input type="checkbox" checked={settled} onChange={e=>setSettled(e.target.checked)}/>I’ve set aside these funds. No card charge.</label>}</>}
        <button className="pay-primary" disabled={!canSend||busy}>Review <ArrowUpRight/></button>
      </form>}
      {data.card && !hosted && deposit && !intent && !receipt && <small className="pay-help">Manual funding · Bank cards aren’t connected.</small>}
      {error&&<p role="alert">{error}</p>}
      </section>
    </div>
    {data.entries.length>0 && !intent&&<section className="pay-history"><h2>Receipts</h2>{data.entries.map(row=>
      <button key={row.id} onClick={()=>{setReceipt(row);reveal();}}>
        {row.kind==="deposit"?<ArrowDownLeft/>:<ArrowUpRight/>}<span>{row.kind==="deposit"?"Added to wallet":row.recipient}<small>{stamp(row.at)}</small></span>
        <strong>{row.kind==="deposit"?"+":"−"}{formatMoney(row.amount)}</strong><ReceiptText/>
      </button>)}</section>}
  </div>;
}
export function mountPay(host:HTMLElement,nonce?:string) {
  createRoot(host).render(<MotionConfig nonce={nonce} reducedMotion="user"><Pay host={host}/></MotionConfig>);
}
const host=document.querySelector<HTMLElement>(".pay-root");
if(host)mountPay(host,host.closest("main")?.nonce);
