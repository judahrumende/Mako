import { metricText } from "./workspace-dom.js";
import { aud, el } from "./workspace-ui.js";

const usd = new Intl.NumberFormat(undefined, {
  style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 9,
});

function modelAmounts(costs) {
  if (!costs) return "Unavailable";
  const items = [];
  for (const [amount, label] of [
    [costs.confirmedNanos, "confirmed"],
    [costs.estimatedNanos, "estimated"],
    [costs.reservedNanos, "reserved"],
  ]) {
    if (amount !== null) items.push(`${usd.format(amount / 1e9)} ${label}`);
  }
  if (costs.unknownSubscription) items.push("Subscription charge unknown");
  if (costs.unresolved) items.push("Charges pending review");
  return items.join(" · ") || "No recorded charges";
}

export function renderInsights(host, finance, workerCount) {
  const chief = workerCount !== null;
  const scope = chief ? "Fleet" : "Business";
  const ledger = finance?.ledger;
  const list = el("dl");
  function row(label, value) {
    list.append(el("dt", "", label), el("dd", "", value));
  }
  row(`${scope} confirmed revenue`, ledger ? metricText(aud(ledger.revenueCents)) : "Unavailable");
  row(`${scope} operating expenses`, ledger ? `${aud(ledger.expensesCents)} recorded` : "Unavailable");
  row(chief ? "Chief model costs" : "Worker model costs", modelAmounts(finance?.costs));
  row(`${scope} profit`, "Unavailable. No reconciled profit recorded.");
  if (chief) row("Workers managed", metricText(workerCount));
  else row("Business age", "Unavailable");
  host.replaceChildren(el("h2", "", "Insights"), list);
}
