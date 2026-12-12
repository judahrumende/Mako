import { observeChiefOverview } from "./workspace-activity.js";
import { segments } from "./workspace-library.js";
import { preference, remember } from "./workspace-live-preferences.js";
import { aud, el, get, link, recordedTime } from "./workspace-ui.js";

const list = document.getElementById("feed-events");
const status = document.getElementById("feed-status");
const empty = {
  All: "No activity recorded yet.",
  Money: "No money activity recorded yet.",
  Agents: "No agent activity recorded yet.",
  Customers: "No customer activity recorded yet.",
};
const stamp = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", hour: "numeric", minute: "numeric", second: "numeric",
});
let filter = preference("filter", empty, "All");
let business = new URLSearchParams(location.search).get("business");
let snapshot;
let request;
let offline = false;
const confirmed = new Map();

function render() {
  const events = (snapshot?.events ?? []).filter(event => filter === "All" || event.category === filter);
  const unavailable = snapshot?.unavailable.filter(category => filter === "All" || category === filter);
  let message = snapshot ? "" : "Checking activity…";
  if (offline) {
    const last = recordedTime(snapshot?.checkedAt);
    message = `Feed unavailable.${last ? ` Last checked ${last}.` : ""} Retrying…`;
  } else if (unavailable?.length) {
    message = unavailable.map(category => {
      const last = recordedTime(confirmed.get(category));
      return `${category} activity unavailable.${last ? ` Last confirmed ${last}.` : ""}`;
    }).join(" ") + " Retrying…";
  } else if (snapshot && !events.length) message = empty[filter];
  if (status.textContent !== message) status.textContent = message;

  const nodes = [...list.children];
  const visible = new Set(events.map(event => event.id));
  const edge = list.getBoundingClientRect().top;
  const anchor = list.scrollTop > 0 && nodes.find(node => visible.has(node.dataset.id) && node.getBoundingClientRect().bottom > edge);
  const top = anchor && anchor.getBoundingClientRect().top - edge;
  const previous = new Map(nodes.map(node => [node.dataset.id, node]));
  for (const [id, node] of previous) if (!visible.has(id)) node.remove();
  for (const [index, event] of events.entries()) {
    let node = previous.get(event.id);
    if (!node) {
      const time = el("time", "", stamp.format(event.at));
      time.dateTime = new Date(event.at).toISOString();
      time.title = recordedTime(event.at);
      const source = link("", event.href, "live-event");
      source.append(time, el("span"));
      node = el("li", "", source);
      node.dataset.id = event.id;
    }
    const text = event.category === "Money" ? `${event.label} · ${aud(event.amountCents)}` : event.label;
    const label = node.querySelector("span");
    if (label.textContent !== text) label.textContent = text;
    if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null);
  }
  if (anchor?.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - top;
}

document.getElementById("feed-filters").append(segments("Activity filter", Object.keys(empty), filter, choice => {
  filter = choice;
  remember("filter", filter);
  list.scrollTop = 0;
  render();
}));

async function refresh() {
  if (request || document.hidden) return;
  const query = business === null ? "" : `?agent=${encodeURIComponent(business)}`;
  const reading = get(`/api/live/feed${query}`);
  request = reading;
  try {
    const data = await reading;
    if (request !== reading) return;
    for (const category of ["Money", "Agents", "Customers"]) {
      if (!data.unavailable.includes(category)) confirmed.set(category, data.checkedAt);
    }
    const focused = document.activeElement.closest("#feed-events li")?.dataset.id;
    const events = new Map(data.events.map(event => [event.id, event]));
    for (const event of snapshot?.events ?? []) {
      if (!events.has(event.id) && (event.id === focused || data.unavailable.includes(event.category))) {
        events.set(event.id, event);
      }
    }
    const sorted = [...events.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    const counts = new Map();
    const pinned = events.get(focused);
    if (pinned) counts.set(pinned.category, 1);
    data.events = sorted.filter(event => {
      if (event === pinned) return true;
      const count = (counts.get(event.category) ?? 0) + 1;
      counts.set(event.category, count);
      return count <= data.limit;
    });
    snapshot = data;
    offline = false;
  } catch {
    if (request !== reading) return;
    offline = true;
  }
  request = undefined;
  render();
}

export function setFeedBusiness(workerId) {
  if (business === workerId) return;
  business = workerId;
  snapshot = request = undefined;
  confirmed.clear();
  offline = false;
  render();
  void refresh();
}

observeChiefOverview(refresh, () => 5000);
