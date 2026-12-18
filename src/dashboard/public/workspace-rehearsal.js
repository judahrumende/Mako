import { el, button, primary, get, link } from "./workspace-ui.js";
import { disclosure, icon, status } from "./workspace-library.js";
import { metricText } from "./workspace-dom.js";

const root = document.querySelector("#practice");
const key = "archipelago.practice.order.v1";
const money = cents => (cents / 100).toLocaleString("en-AU", {style:"currency", currency:"AUD", minimumFractionDigits:0});
const steps = {
  start: ["Storefront", "Supplier price audit", "Compare two price lists. Get a report of price changes, new products and missing items.", "enquire", "Request a quote"],
  enquire: ["Manager", "New enquiry", "Harbour Supply wants to compare two supplier exports. This fictional buyer has requested a quote.", "quote", "Approve sample quote"],
  quote: ["Buyer", "Review the quote", "One supplier · Two matching CSV exports · Report in one business day. Errors corrected at no charge.", "accept", "Accept quote"],
  accept: ["Manager", "Quote accepted", "Harbour Supply approved both sample exports and the quoted terms.", "invoice", "Prepare invoice"],
  invoice: ["Owner", "Match the deposit", "Match the invoice reference and full amount to the simulated bank record.", "settle", "Match sample deposit"],
  settle: ["Manager", "Payment verified", "The reference and amount match. The team can now release the comparison.", "deliver", "Deliver report"],
  deliver: ["Buyer", "Check the report", "Two sample exports compared. Unchanged items are excluded.", "approve", "Accept delivery"],
  approve: ["Owner", "Verify your receipt", "Check a separate sample Owner receipt after the A$10 processing cost. Only this step advances the payout goal.", "payout", "Verify sample receipt"],
  payout: ["Owner", "Receipt verified", "The net earnings count once toward the sample goal. Your real balances and deadlines are unchanged."],
  reverse: ["Owner", "Payment reversed", "Report access is closed. Revenue and payout progress were reversed. The processing cost remains."],
};
const failures = {wrong:"Reference mismatch. Delivery is blocked.",short:"One cent short. Delivery is blocked.",duplicate:"Duplicate ignored. Revenue unchanged."};
let history = [], pending = false;
const line = (label, value) => el("div","pr-line",el("span","",label),el("strong","",value));
function control(name, label, main = false) {
  const node = button(label, () => replay(name === "reset" ? [] : [...history, name], true), main ? primary : undefined);
  node.dataset.action = name;
  return node;
}
function render({order:o, portfolio:p, clock, now, review}, focus) {
  const [role, title, description, next, cta] = steps[o.stage];
  const days = clock.deadline && Math.floor((clock.deadline - now) / 86400000);
  const period = review ? "Sample month" : "Sample week";
  const header = el("header","pr-header",el("div","",link("Settings","/settings#rehearsal"),
    el("h1","","Sales rehearsal"), el("small","",days ? period+" · "+days+" days left" : "Sample clock stopped")), status("Practice only","neutral"));
  const hero = el("section","pr-hero");
  const image = el("img"); image.src = "/art/market-stall.webp"; image.alt = "";
  if (o.stage === "start") hero.append(image);
  const heading = el("h2","",review ? "Week one missed" : title);
  heading.tabIndex = -1;
  const content = el("div","pr-content",el("small","",role + "  ·  " + p.manager + "’s team"), heading, el("p","",description));
  if (review) {
    content.replaceChildren(el("small","","Chief of Staff · Recovery"),heading,
      el("p","","Week one closed "+money(clock.milestones[0].gapAtDeadlineCents)+" short. The original deadline stays on record."),
      el("p","",o.payoutCents ? "Only one buyer paid. Test whether another distributor wants this audit before increasing spend." : "Review the reversal and check the buyer’s concern before offering another audit."),
      el("p","","Keep the reserve intact. Review again in 24 hours."));
  }
  if (!review && o.stage !== "reverse") content.append(line(o.stage === "approve" || o.stage === "payout" ? "Net earnings" : "One-time audit · AUD",
    money(["approve","payout"].includes(o.stage) ? o.profitCents : o.priceCents)));
  if (["invoice","settle"].includes(o.stage)) content.append(line("Reference",o.reference));
  if (o.report && !review) content.append(el("pre","",o.report));
  const feedback = failures[history.at(-1)];
  if (feedback) content.append(el("p","pr-feedback",feedback));
  content.append(next ? control(next,cta,true) : control("reset","Rehearse again",true));
  const alternatives = el("div","pr-options");
  if (o.stage === "invoice") {
    if (!history.includes("wrong")) alternatives.append(control("wrong","Wrong reference"));
    if (!history.includes("short")) alternatives.append(control("short","Short payment"));
  }
  if (!next && !review) alternatives.append(control("review","End sample week"));
  if (o.revenueCents && !review) {
    if (!history.includes("duplicate")) alternatives.append(control("duplicate","Replay deposit"));
    alternatives.append(control("reverse","Reverse payment"));
  }
  if (alternatives.childElementCount) content.append(alternatives);
  hero.append(content);

  const bar = el("progress"); bar.max = clock.targetCents; bar.value = clock.paidCents;
  bar.setAttribute("aria-label","Practice payout progress");
  const finance = el("section","pr-finance",
    el("small","",money(clock.targetCents)+" payout goal · AUD"),
    el("h2","",money(clock.remainingCents) + " to go"),bar,
    line("Revenue",metricText(money(o.revenueCents))),line("Costs",metricText(money(o.costCents))),
    line("Profit",metricText(money(o.profitCents))),line("Owner payout",metricText(money(o.payoutCents))));
  const hearing = disclosure("Judge’s decision",el("p","",p.decision),
    ...p.cases.map(c=>el("section","",el("strong","",c.name+" · "+money(c.requestCents)),el("p","",c.argument),
      el("p","","Challenge · "+c.challenge),el("p","","Response · "+c.response))));
  const team = disclosure("Team selection",el("p","","Chief of Staff → "+p.manager+" → "+p.agents.join(" and ")),
    ...p.counts.map((count,i)=>line(["Opportunities","Shortlist","Market tests","Focus"][i],String(count))),
    line("Practice allocation",money(p.allocatedCents)),line("Protected reserve",money(p.reserveCents)));
  const log = disclosure("Order history", ...history.map((name,i)=>el("p","",String(i+1)+". "+(failures[name] || (name === "review" ? "Week one reviewed" : steps[name][1])))));
  const aside = el("aside","pr-side",finance,team,hearing,history.length ? log : null);
  const footer = el("footer","pr-footer",el("span","",icon("lock-simple")," Fictional buyer · No messages or money sent"),next && history.length ? control("reset","Restart") : null);
  root.replaceChildren(header,el("div","pr-grid",hero,aside),footer);
  root.dataset.stage = review ? "review" : o.stage;
  if (focus) heading.focus();
}
async function replay(events, focus = false) {
  if (pending) return;
  pending = true;
  root.setAttribute("aria-busy","true");
  try {
    const result = await get("/api/rehearsal",{method:"POST",mode:"cors",referrerPolicy:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(events)});
    history = events;
    render(result,focus);
    try { sessionStorage.setItem(key,JSON.stringify(events)); } catch { /* optional reload recovery */ }
  } catch {
    root.removeAttribute("data-stage");
    const error = el("p","","Couldn’t load the rehearsal. Your live records are unchanged.");
    error.role = "alert";
    root.replaceChildren(error,button("Retry",()=>replay(events,true)),control("reset","Restart"));
  } finally {
    pending = false;
    root.setAttribute("aria-busy","false");
  }
}
document.title = "Sales rehearsal · Mako";
try { history = JSON.parse(sessionStorage.getItem(key) ?? "[]"); } catch { history = []; }
void replay(history);
