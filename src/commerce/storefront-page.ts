import type { ShopOrder, shops } from "./storefront.js";
const amount = (cents: number) => "A$" + (cents / 100).toFixed(2);
export function renderShop(
  all: typeof shops,
  shop?: (typeof shops)[number],
  path?: string,
  o?: ShopOrder,
  blocked = false,
  links: { path: string; label: string }[] = [],
) {
  const form = (contents: string) =>
    `<form method="post" action="${path}"><input type="hidden" name="terms" value="${o?.termsHash ?? ""}">${contents}</form>`;
  const button = (value: string, label: string) => `<button name="action" value="${value}">${label}</button>`;
  const intro = shop
    ? `<h1>${shop.offer}</h1><p>${shop.scope} ${amount(shop.totalCents)} AUD. Each stage delivered within 48 hours of cleared payment. Correction or refund for errors.</p>
  <details><summary>Free sample</summary><p>${shop.sample}</p></details>
  ${
    blocked
      ? "<p>You opted out across all shops.</p>"
      : form(`<label>Payment schedule <select name="plan"><option value="single">Upfront</option><option value="split">A$50 input check + ${amount(shop.totalCents - 5000)} report</option></select></label>
  <label><input required type="checkbox" name="permission" value="yes"> Allow a reply to this enquiry</label>
  <label><input type="checkbox" name="marketing" value="yes"> Allow occasional offers from ${shop.name}</label>
  ${button("enquire", "Request quote")}`)
  }`
    : `<h1>Choose a service</h1>${all.map((s) => `<a class="card" href="${s.path}"><b>${s.name} ↗</b><br>${s.offer} · ${amount(s.totalCents)}</a>`).join("")}${links.length ? "<h2>Your orders</h2>" : ""}${links.map((link) => `<p><a href="${link.path}">${link.label}</a></p>`).join("")}`;
  const titles: Record<string, string> = {
    enquiry: "Awaiting approval",
    quoted: "Review your quote",
    invoiced: "Your invoice",
    settled: "Payment matched",
    delivered: "Review delivery",
    accepted: "Delivery accepted",
    disputed: "Dispute recorded",
    reversed: "Payment reversed",
    suppressed: "Contact stopped",
  };
  const order = o
    ? `<h1>${titles[o.status]}</h1><p>${o.terms}</p>
    ${
      o.status === "quoted"
        ? form(`<details><summary>View sample files</summary><pre>${o.inputs.before}\n\n${o.inputs.after}</pre></details>
      <label><input required type="checkbox" name="inputs" value="yes"> I authorise both sample files for this order</label>${button("accept", "Accept quote")}`)
        : ""
    }
    ${o.due ? `<p>Simulated AUD transfer to ${shop!.name} · due ${o.due} UTC. Use the exact stage reference in the rehearsal. Never transfer real funds.</p>` : ""}
    ${o.stages
      .map(
        (
          s,
          i,
        ) => `<section><b>Stage ${i + 1} · ${amount(s.amountCents)} · ${s.reversed ? "Reversed" : s.creditId ? "Matched" : "Pending"}</b><br><code>${s.reference}</code>
    ${s.released && o.status !== "reversed" ? `<pre>${s.artifact}</pre>` : ""}</section>`,
      )
      .join("")}
    ${o.status === "delivered" ? form(button("acceptDelivery", "Accept delivery") + button("dispute", "Dispute delivery")) : ""}
    ${o.status === "accepted" && !blocked ? `<a href="${shop!.path}">Request another quote with fresh terms</a>` : ""}
    <p><a href="${path}">Refresh order</a></p>
    ${blocked ? "<p>Opted out across all shops.</p>" : form(button("stop", "Opt out across all shops"))}`
    : "";
  return `<!doctype html><html lang="en-AU"><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">
  <title>${shop?.name ?? "Local shops"} · Practice</title>
  <style>
  :root{color-scheme:light dark;--accent:${shop?.id === "stock" ? "#9f4225" : "#116454"}}
  body{margin:0 auto;max-width:36rem;padding:clamp(1rem,5vw,4rem);font:17px/1.55 system-ui;background:light-dark(#faf9f5,#191b1c);color:light-dark(#232727,#f2f1ec);overflow-wrap:anywhere}
  header{border-top:6px solid var(--accent);padding:1rem 0;font-weight:650}small{font-weight:400;display:block}
  h1{font:${shop?.id === "stock" ? "700" : "500"} clamp(2.45rem,8vw,4.25rem)/1.03 ${shop?.id === "stock" ? "system-ui" : "Georgia,serif"};letter-spacing:-.04em;margin:.5em 0}
  section,details,.card{display:block;padding:1em;background:light-dark(#efeee8,#292c2d);border-radius:1rem;margin:1em 0}
  summary,button,select{cursor:pointer}label{display:block;margin:1em 0}
  button,select{font:inherit;padding:.6em 1em;border-radius:.75em;border:1px solid #888;max-width:100%}
  button{background:var(--accent);color:white;border:0;margin:0 .5em .5em 0}
  button+button,button[value=stop]{color:inherit;background:transparent;text-decoration:underline;padding-left:0}
  a{color:inherit;text-underline-offset:.2em}pre{white-space:pre-wrap}input{accent-color:var(--accent);width:1.1rem;height:1.1rem}
  @media(prefers-reduced-motion:no-preference){button{transition:transform .1s}button:active{transform:scale(.975)}}
  </style><header><a href="/">${shop?.name ?? "Australian storefronts"}</a><small>Private rehearsal · Fictional buyers only</small></header><main>${order || intro}</main></html>`;
}
