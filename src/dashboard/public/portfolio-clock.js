import { el, get, link } from "./workspace-ui.js";

const pad = n => String(n).padStart(2,"0");
export function duration(ms) {
  const minutes = Math.max(0,Math.floor(ms/60000));
  return Math.floor(minutes/1440)+"d "+pad(Math.floor(minutes/60)%24)+"h "+pad(minutes%60)+"m";
}

export function mountClock(toolbar,commercial=false) {
  if (!document.querySelector("link[href='/portfolio-lab.css']")) {
    const style = el("link");style.rel="stylesheet";style.href="/portfolio-lab.css";document.head.append(style);
  }
  const clock = link("Practice · Setup","/portfolio#goals","lab-clock");
  if(commercial){
    clock.textContent="Owner goal";
    clock.href="/settings#commercial";
    clock.dataset.ownerClock="";
  }else clock.dataset.labClock="";
  const slot = document.querySelector("#ws-sidebar .ws-panel-scroll");
  const rail = document.querySelector("#ws-rail");
  function place(){
    const mobile = matchMedia("(max-width:650px)").matches;
    const expanded = !document.querySelector("#ws-sidebar").hidden && slot.getClientRects().length;
    const target = mobile ? toolbar : expanded ? slot : rail;
    if(!commercial && document.querySelector("[data-owner-clock]"))return;
    if (target === clock.parentElement) return;
    if (target===slot) slot.prepend(clock);
    else target.firstElementChild.after(clock);
  }
  const layout = new ResizeObserver(place);
  layout.observe(slot); layout.observe(rail); layout.observe(document.body);
  place();
  let latest, synced, offline=false, revision=0;
  function draw(){
    if(!latest) return;
    const {clock:c,launch,now,created,failed} = latest;
    const elapsed = performance.now()-synced;
    const stale=offline || failed || elapsed>60000;
    const text = stale ? "Last known "+new Date(now).toISOString().slice(11,16)+" UTC" : !launch ? "Setup "+duration(now+elapsed-created) :
      c.status==="complete"?"Complete":c.status==="late"?"Met late":c.deadline>now+elapsed ? duration(c.deadline-now-elapsed)+" left" : "Review due";
    const formatted = (commercial?(latest.running?"":"Paused · "):"Practice · ")+text;
    const gap="A$"+(c.remainingCents/100).toLocaleString("en-AU")+" remaining";
    clock.textContent=formatted;
    if(launch && clock.parentElement===slot)clock.append(el("small","",gap));
    clock.title=formatted+" · A$"+(c.remainingCents/100).toLocaleString("en-AU")+" remaining"+(c.status==="recovery"?" · Recovery review":"");
    clock.setAttribute("aria-label",clock.title);
  }
  async function update(data) {
    const seq=++revision;
    try {
      const raw=data || await get(commercial?"/api/commercial-operation/clock":"/api/portfolio-lab/clock");
      const value=commercial ? {...raw,clock:raw.progress?.clock,failed:!raw.progress?.available}:raw;
      if(commercial && !raw.progress?.available){offline=true;if(latest)draw();else clock.textContent="Goal unavailable";return;}
      if(seq!==revision) return;
      if(!value.clock) {clock.hidden=location.pathname!=="/portfolio";return;}
      clock.hidden=false;offline=false;latest=value;synced=performance.now();draw();
    }catch{if(seq===revision){offline=true;if(latest)draw();else clock.textContent="Practice · Offline";}}
  }
  window.addEventListener(commercial?"commercial-update":"practice-clock",e=>update(e.detail));
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)void update();});
  setInterval(()=>{if(!document.hidden)void update();},30000);
  setInterval(draw,10000);
  void update();
}
