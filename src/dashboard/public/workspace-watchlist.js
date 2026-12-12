import { extent, money, percent, steps, svg } from "./workspace-live-chart.js";
import { setFeedBusiness } from "./workspace-live-feed.js";
import { linkedScope, pruneScope, rememberScope } from "./workspace-live-preferences.js";
import { label, meta } from "./workspace-library.js";
import { agentAvatar, el, get, recordedTime } from "./workspace-ui.js";

const list = document.getElementById("watchlist-rows");
const scope = document.getElementById("live-scope");
const status = document.getElementById("watchlist-status");
const buttons = new Map();
let request;
let last;

export function selectedBusiness() {
  return new URLSearchParams(location.search).get("business");
}

function showSelection() {
  const id = selectedBusiness();
  const current = last?.rows.find(row => row.agentId === id);
  scope.textContent = current?.name ?? (id === null ? "All businesses" : last ? "Business unavailable" : "Checking business…");
  for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === id));
}

function select(id) {
  const url = new URL(location.href);
  url.searchParams.delete("agent");
  if (id === null) url.searchParams.delete("business");
  else url.searchParams.set("business", id);
  history.replaceState(history.state, "", url);
  showSelection();
  setFeedBusiness(id);
  window.dispatchEvent(new Event("live:business"));
}

function sparkline(row, checkedAt) {
  const funds = row.fundsCents !== null;
  const metric = funds ? "fundsCents" : "revenueCents";
  const points = row.series.filter(p => p[metric] !== null);
  if (!points.length) return meta(row.activityCount ? `${row.activityCount} recorded` : "Unavailable");
  const { low, high } = extent([points], metric, points[0][metric]);
  const start = points[0].at;
  const y = value => high === low ? 12 : 22 - 20 * (value - low) / (high - low);
  const series = !funds ? "Revenue" : row.agentId === null ? "Fleet funds" : "Business funds";
  const image = svg("svg", { viewBox: "0 0 96 24", role: "img", "aria-label": `${series} trend by confirmation time` });
  const x = at => 96 * (at - start) / Math.max(1, checkedAt - start);
  const [path] = steps(points, metric, x, y);
  image.append(svg("path", { d: path.line }));
  return image;
}

function render(data) {
  const previous = new Map(buttons);
  for (const [index, row] of data.rows.entries()) {
    const { agentId, name, avatar, fundsCents, performanceCents, performancePercent, revenueCents } = row;
    let button = buttons.get(agentId);
    if (!button) {
      button = el("button", "live-business");
      button.addEventListener("click", () => {
        select(agentId);
        rememberScope();
      });
      buttons.set(agentId, button);
      list.insertBefore(button, list.children[index] ?? null);
    }
    previous.delete(agentId);
    const coverage = row.coverage === "missing" ? "History unavailable"
      : row.coverage === "complete" ? null : row.coveredFrom === null ? "Partial history · Opening funds unavailable"
      : `Partial history · Since ${recordedTime(row.coveredFrom)}`;
    button.replaceChildren(
      agentId === null ? el("span", "", "∑") : agentAvatar({ id: agentId, name, avatar }),
      el("span", "", label(name), row.profileUnavailable ? meta("Profile unavailable") : null,
        meta(`Revenue ${money(revenueCents, "unavailable")}`), coverage && meta(coverage)),
      sparkline(row, data.checkedAt),
      el("span", "", label(`Funds ${money(fundsCents, "unavailable")}`), meta(`Performance ${money(performanceCents, "unavailable")} · ${percent(performancePercent)}`)));
  }
  for (const [id, button] of previous) {
    if (button === document.activeElement) buttons.get(null).focus({ preventScroll: true });
    button.remove();
    buttons.delete(id);
  }
  pruneScope(buttons);
  if (!linkedScope && !buttons.has(selectedBusiness())) select(null);
  else showSelection();
}

async function refresh({ from, period }) {
  const reading = get(`/api/live/watchlist?from=${from}`);
  request = reading;
  try {
    const data = await reading;
    if (request !== reading) return;
    last = data;
    render(data);
    window.dispatchEvent(new CustomEvent("live:watchlist", { detail: { data, period } }));
    status.textContent = data.rows[0].coverage === "missing" ? "No recorded funds or revenue yet."
      : data.rows[0].revenueCents === null ? "Payment attribution incomplete. Only known activity is shown."
      : data.rows.length === 1 ? "" : "Trends show tracked funds, or confirmed revenue when opening funds are unavailable.";
  } catch {
    if (request !== reading) return;
    window.dispatchEvent(new CustomEvent("live:watchlist", { detail: { data: null, period } }));
    status.textContent = `Watchlist unavailable.${last ? ` Last confirmed ${recordedTime(last.checkedAt)}.` : ""} Retrying…`;
  }
}

const initial = new URLSearchParams(location.search);
if (initial.has("agent") || initial.has("business")) select(initial.get("business") || initial.get("agent") || null);
else showSelection();
window.addEventListener("live:period", event => void refresh(event.detail));
