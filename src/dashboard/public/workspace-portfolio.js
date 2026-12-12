import { observeChiefOverview } from "./workspace-activity.js";
import { mountComparison, svg } from "./workspace-comparison.js";
import { meta, segments, stack } from "./workspace-library.js";
import { preference, remember } from "./workspace-live-preferences.js";
import { setNumber } from "./workspace-numbers.js";
import { financialMarkers } from "./workspace-markers.js";
import { aud, el, get, link, recordedTime } from "./workspace-ui.js";

const money = cents => cents == null ? "Unavailable" : aud(cents);
const format = { style: "currency", currency: "AUD", currencyDisplay: "code" };
const metrics = { "Tracked funds": "fundsCents", "Confirmed revenue": "revenueCents", Profit: "profitCents" };
const day = 86_400_000;
function monthsAgo(now, count) {
  const date = new Date(now);
  const target = date.getUTCMonth() - count;
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), target + 1, 0)).getUTCDate();
  return date.setUTCMonth(target, Math.min(lastDay, date.getUTCDate()));
}
const periods = {
  LIVE: now => now - 900_000,
  "1H": now => now - 3_600_000,
  "1D": now => now - day,
  "1W": now => now - 7 * day,
  "1M": now => monthsAgo(now, 1),
  "3M": now => monthsAgo(now, 3),
  "1Y": now => monthsAgo(now, 12),
  ALL: () => 0,
};
let period = preference("period", periods, "1D");
let metric = preference("metric", metrics, "Tracked funds");
let last;
let request;
let stale = false;
const portfolio = document.getElementById("portfolio");
const amount = el("div", "live-funds");
const summary = stack();
const clock = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const graph = el("div", "live-graph");
const cursor = el("div", "live-cursor");
cursor.role = "slider";
cursor.tabIndex = 0;
const vertical = el("div", "live-vertical");
const horizontal = el("div", "live-horizontal");
const endpoint = el("div", "live-endpoint");
const readout = el("span", "live-readout");
const scale = el("div", "live-scale");
const axis = el("div", "live-axis");
const chart = el("div", "live-plot", graph, endpoint, cursor, vertical, horizontal, scale, readout);
const markers = financialMarkers(chart);
const coverage = meta("Checking financial history…");
coverage.setAttribute("role", "status");
const profitReason = "Profit unavailable. Expenses and currency conversions are not fully reconciled.";
const details = el("details", "", el("summary", "", "How funds are calculated"),
  el("p", "", "Percentage performance divides funds performance by positive opening funds."),
  el("p", "", "Tracked funds are recorded capital, not a bank balance. Funds performance excludes deposits and withdrawals. It is not a timing-adjusted return."),
  el("p", "", profitReason),
  link("Review separate USD model costs", "/finance?tab=model-costs"));
const metricsControl = segments("Metric", Object.keys(metrics), metric, choice => {
  if (metric === choice) return;
  clearInspection();
  metric = choice;
  remember("metric", metric);
  render({ metricChanged: true });
});
const timeframes = segments("Timeframe", Object.keys(periods), period, choice => {
  if (period === choice) return;
  period = choice;
  remember("period", period);
  reset();
});
const single = el("div", "", chart, axis, markers.panel);
const surface = { cursor, vertical, horizontal, readout };
portfolio.append(metricsControl, amount, summary, mountComparison(single, bindInspection), single, timeframes, coverage, details);

function clearInspection(view = surface) {
  view.selected = undefined;
  view.vertical.hidden = view.readout.hidden = true;
  if (view.horizontal) view.horizontal.hidden = true;
}

function plot(data, field) {
  const start = field === "fundsCents" ? data.coveredFrom
    : period === "ALL" ? data.events[0]?.at ?? data.checkedAt : data.from;
  const end = data.checkedAt;
  const span = end - start;
  const points = data.series.filter(p => p.at >= start);
  let low = data[field];
  let high = low;
  for (const point of points) {
    if (point[field] == null) continue;
    low = Math.min(low, point[field]);
    high = Math.max(high, point[field]);
  }
  const x = at => span ? 100 * (at - start) / span : 100;
  const y = value => high === low ? 50 : 90 - 74 * (value - low) / (high - low);
  const name = `${metric} · ${period}`;
  const image = svg("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", role: "img",
    "aria-label": `${name} by confirmation time, low ${money(low)}, high ${money(high)}` });
  const gradient = svg("linearGradient", { id: "portfolio-fill", gradientUnits: "userSpaceOnUse", x1: 0, x2: 0, y1: 0, y2: 100 });
  gradient.append(svg("stop", { offset: 0, "stop-color": "currentColor", "stop-opacity": .2 }),
    svg("stop", { offset: 1, "stop-color": "currentColor", "stop-opacity": .01 }));
  image.append(gradient);
  let line = "";
  let left;
  for (const [index, point] of points.entries()) {
    const value = point[field];
    if (value == null) continue;
    const right = x(point.at);
    if (!line) left = right;
    line += line ? `H${right}V${y(value)}` : `M${left} ${y(value)}`;
    if (points[index + 1]?.[field] == null) {
      image.append(svg("path", { d: `${line}V100H${left}Z`, fill: "url(#portfolio-fill)" }),
        svg("path", { d: line, stroke: "currentColor" }));
      line = "";
    }
  }
  graph.replaceChildren(image);
  endpoint.hidden = stale;
  endpoint.style.top = `${y(data[field])}%`;
  scale.replaceChildren(meta(`High ${money(high)}`), meta(`Low ${money(low)}`));
  axis.replaceChildren(meta(recordedTime(start)), meta(recordedTime(end)));
  markers.update(data, field, start, x);
  const describe = at => {
    const value = points.findLast(point => point.at <= at)?.[field] ?? null;
    return { text: money(value), top: value === null ? null : y(value) };
  };
  bindInspection(surface, { points, name, start, end, x, describe });
}

function bindInspection(view, { points, name, start, end, x, describe }) {
  const { cursor, vertical, horizontal, readout } = view;
  cursor.setAttribute("aria-label", `${name} · Inspect by time`);
  cursor.setAttribute("aria-valuemin", start);
  cursor.setAttribute("aria-valuemax", end);

  function inspect(time, show = true) {
    const at = Math.max(start, Math.min(end, Math.round(time)));
    const preview = describe(at);
    const text = `${clock.format(at)} · ${preview.text}`;
    cursor.setAttribute("aria-valuenow", at);
    cursor.setAttribute("aria-valuetext", text);
    if (!show) return clearInspection(view);
    view.selected = at;
    vertical.hidden = readout.hidden = false;
    vertical.style.left = `${x(at)}%`;
    if (horizontal) {
      horizontal.hidden = preview.top === null;
      if (preview.top !== null) horizontal.style.top = `${preview.top}%`;
    }
    readout.textContent = text;
  }
  cursor.onfocus = () => inspect(view.selected ?? end);
  cursor.onblur = () => clearInspection(view);
  cursor.onpointerdown = cursor.onpointermove = event => {
    const box = cursor.getBoundingClientRect();
    inspect(start + (end - start) * (event.clientX - box.left) / box.width);
  };
  cursor.onpointerleave = event => {
    if (event.pointerType === "mouse") clearInspection(view);
  };
  cursor.onkeydown = event => {
    const at = view.selected ?? end;
    switch (event.key) {
      case "Home": inspect(start); break;
      case "End": inspect(end); break;
      case "ArrowLeft":
      case "ArrowDown": inspect(points.findLast(p => p.at < at)?.at ?? start); break;
      case "ArrowRight":
      case "ArrowUp": inspect(points.find(p => p.at > at)?.at ?? end); break;
      case "Escape": clearInspection(view); return;
      default: return;
    }
    event.preventDefault();
  };
  inspect(view.selected ?? end, view.selected !== undefined);
}

function render({ metricChanged = false, previous } = {}) {
  const data = last;
  const field = metrics[metric];
  const value = data?.[field];
  setNumber(amount, value == null ? null : value / 100, {
    format, stale: stale || metricChanged, unavailable: !data && !stale ? "…" : "Unavailable",
  });
  summary.replaceChildren();
  chart.toggleAttribute("data-changed", previous != null && previous !== value);
  chart.hidden = axis.hidden = value == null;
  if (chart.hidden) {
    clearInspection();
    markers.clear();
  }
  details.hidden = metric === "Profit";
  const range = period === "LIVE" ? "LIVE · Last 15 minutes" : period;
  let message = "Checking financial history…";
  if (data) {
    const gain = metric === "Tracked funds" ? data.performanceCents : value;
    portfolio.dataset.trend = gain > 0 ? "gain" : gain < 0 ? "loss" : "neutral";
    if (value != null) plot(data, field);
    if (metric === "Tracked funds") {
      const percent = data.performancePercent === null ? "Percentage unavailable"
        : `${data.performancePercent.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
      summary.append(
        el("span", "live-performance", `Funds performance ${gain > 0 ? "+" : ""}${money(gain)} · ${percent}`),
        meta(`Change ${money(data.changeCents)} · Opening funds ${money(data.openingCents)}`),
        meta(`Confirmed revenue ${money(data.revenueCents)} · ${range}`));
    } else {
      summary.append(meta(metric === "Profit" ? profitReason : `${range} · Confirmed payments less reversals`));
    }
    message = data.coverage === "missing" ? "No financial history yet."
      : metric === "Confirmed revenue" && value === null ? "Payment evidence unavailable."
      : metric !== "Tracked funds" || data.coverage === "complete" ? `${range} · By confirmation time`
      : data.coveredFrom === null ? "Partial history. Opening funds unavailable."
      : `Partial ${range} history. Change and performance since ${recordedTime(data.coveredFrom)}.`;
    if (data.milestones === null) message += " Revenue milestones unavailable.";
  }
  if (stale) message = data ? `${message} Stale. Last confirmed ${recordedTime(data.checkedAt)}. Retrying…` : "Financial history unavailable. Retrying…";
  if (coverage.textContent !== message) coverage.textContent = message;
}

async function refresh() {
  if (request || document.hidden) return;
  const from = periods[period](Date.now());
  const agent = new URLSearchParams(location.search).get("business");
  const params = new URLSearchParams({ from });
  if (agent) params.set("agent", agent);
  const read = get(`/api/tracked-funds?${params}`);
  request = read;
  window.dispatchEvent(new CustomEvent("live:period", { detail: { from, period } }));
  const previous = last;
  try {
    const data = await read;
    if (request !== read) return;
    last = data;
    stale = false;
  } catch {
    if (request !== read) return;
    stale = true;
  }
  request = null;
  render({ previous: previous?.[metrics[metric]] });
}

function reset() {
  request = null;
  last = null;
  stale = false;
  render();
  void refresh();
}

render();
window.addEventListener("live:business", reset);
observeChiefOverview(refresh, () => 5000);
