import { observeChiefOverview } from "./workspace-activity.js";
import { meta, stack } from "./workspace-library.js";
import { audNumber } from "./workspace-numbers.js";
import { aud, el, get, link, recordedTime } from "./workspace-ui.js";

const money = cents => cents === null ? "Unavailable" : aud(cents);
const portfolio = document.getElementById("portfolio");
const amount = el("div", "live-funds");
const summary = stack();
const chart = el("div", "live-plot");
const coverage = meta("Checking financial history…");
coverage.setAttribute("role", "status");
const details = el("details", "", el("summary", "", "How funds are calculated"),
  el("p", "", "Percentage performance divides funds performance by positive opening funds."),
  el("p", "", "Tracked funds are recorded capital, not a bank balance. Funds performance excludes deposits and withdrawals. It is not a timing-adjusted return."),
  el("p", "", "Profit unavailable. Expenses and currency conversions are not fully reconciled. "),
  link("Review separate USD model costs", "/finance?tab=model-costs"));
portfolio.append(el("h2", "", "Tracked funds"), amount, summary, chart, coverage, details);

function plot(data) {
  const points = data.series.filter(point => point.fundsCents !== null);
  chart.replaceChildren();
  if (!points.length) return;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 640 200");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Tracked funds by confirmation time, ${money(data.openingCents)} to ${money(data.fundsCents)}`);
  let low = data.openingCents;
  let high = low;
  for (const point of points) {
    low = Math.min(low, point.fundsCents);
    high = Math.max(high, point.fundsCents);
  }
  const y = value => high === low ? 100 : 184 - 168 * (value - low) / (high - low);
  const span = Math.max(1, data.checkedAt - data.coveredFrom);
  const path = document.createElementNS(svg.namespaceURI, "path");
  const steps = points.map(p => `H${640 * (p.at - data.coveredFrom) / span}V${y(p.fundsCents)}`);
  path.setAttribute("d", `M0 ${y(data.openingCents)}${steps.join("")}`);
  path.setAttribute("stroke", data.performanceCents > 0 ? "var(--success)" : data.performanceCents < 0 ? "var(--danger)" : "currentColor");
  svg.append(path);
  chart.append(svg, el("div", "live-axis", meta(recordedTime(data.coveredFrom)), meta(recordedTime(data.checkedAt))));
}

let last;
let request;
async function refresh() {
  if (request || document.hidden) return;
  const agent = new URLSearchParams(location.search).get("business");
  const from = Date.now() - 86_400_000;
  const params = new URLSearchParams({ from });
  if (agent) params.set("agent", agent);
  const reading = request = get(`/api/tracked-funds?${params}`);
  window.dispatchEvent(new CustomEvent("live:period", { detail: { from } }));
  try {
    const data = await reading;
    if (request !== reading) return;
    last = data;
    audNumber(data.fundsCents, amount);
    plot(data);
    const percent = data.performancePercent === null ? "Percentage unavailable"
      : `${data.performancePercent.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
    summary.replaceChildren(
      el("span", "", `Funds performance ${money(data.performanceCents)} · ${percent}`),
      meta(`Change ${money(data.changeCents)} · Opening funds ${money(data.openingCents)}`),
      meta(`Confirmed revenue ${money(data.revenueCents)} · 1D`));
    coverage.textContent = data.coverage === "missing" ? "No financial history yet."
      : data.coverage === "complete" ? "1D · By confirmation time"
      : data.coveredFrom === null ? "Partial history. Opening funds unavailable."
      : `Partial 1D history. Change and performance since ${recordedTime(data.coveredFrom)}.`;
  } catch {
    if (request !== reading) return;
    audNumber(last?.fundsCents ?? null, amount, true);
    coverage.textContent = last ? `Stale. Last confirmed ${recordedTime(last.checkedAt)}. Retrying…` : "Financial history unavailable. Retrying…";
  } finally { if (request === reading) request = undefined; }
}

window.addEventListener("live:business", () => {
  request = last = undefined;
  audNumber(null, amount);
  chart.replaceChildren();
  summary.replaceChildren();
  coverage.textContent = "Checking financial history…";
  void refresh();
});
observeChiefOverview(refresh, () => 5000);
