import { observeBusinessData } from "./workspace-live-business.js";
import { segments } from "./workspace-library.js";
import { preference, remember } from "./workspace-live-preferences.js";
import { aud, el, link, recordedTime } from "./workspace-ui.js";

const list = document.getElementById("feed-events");
const status = document.getElementById("feed-status");
const empty = {
  All: "No activity recorded yet.",
  Money: "No money activity recorded yet.",
  Costs: "No costs recorded yet.",
  Agents: "No agent activity recorded yet.",
  Customers: "No customer activity recorded yet.",
};
const stamp = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", hour: "numeric", minute: "numeric", second: "numeric",
});
let filter = preference("filter", empty, "All");
let snapshot;
let offline = false;
const confirmed = new Map();
const controlSection = document.getElementById("live-continue");
const controlRows = document.getElementById("live-continue-rows");
const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "code", maximumFractionDigits: 9 });

function renderControls(controls, stale) {
  const old = new Map([...controlRows.children].map(node => [node.dataset.id, node]));
  const ids = new Set(controls.map(control => control.id));
  for (const [id, node] of old) {
    if (ids.has(id)) continue;
    if (node.contains(document.activeElement)) {
      const heading = document.getElementById("feed-title");
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    node.remove();
  }
  for (const [index, control] of controls.entries()) {
    let node = old.get(control.id);
    if (!node) {
      node = el("div", "live-control", el("span"));
      node.dataset.id = control.id;
    }
    node.querySelector("span").textContent = control.reason + (stale || control.stale ? " · Last confirmed" : "");
    let anchor = node.querySelector("a");
    if (control.href) {
      if (!anchor) { anchor = link(control.action, control.href, "ws-link"); node.append(anchor); }
      anchor.textContent = control.action;
      anchor.href = control.href;
    } else anchor?.remove();
    if (controlRows.children[index] !== node) controlRows.insertBefore(node, controlRows.children[index] ?? null);
  }
  controlSection.hidden = !controls.length;
}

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
    const amount = event.category === "Money" ? aud(event.amountCents)
      : event.kind === "model-cost" ? `${usd.format(event.amountNanos / 1e9)}${event.estimated ? " estimated" : " confirmed"}`
      : event.category === "Costs" ? (event.currency === "AUD" ? aud(event.amountCents) : usd.format(event.amountCents / 100)) : "";
    const text = amount ? `${event.label} · ${amount}` : event.label;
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

observeBusinessData("/api/live/feed", {
  clear() {
    snapshot = undefined;
    confirmed.clear();
    offline = false;
    renderControls([], false);
    render();
  },
  update(data) {
    if (data && snapshot && data.checkedAt < snapshot.checkedAt) return;
    offline = !data;
    if (!data) {
      renderControls(snapshot?.controls ?? [], true);
      return render();
    }
    const controls = [...(data.controls ?? [])];
    const ids = new Set(controls.map(control => control.id));
    for (const control of snapshot?.controls ?? []) {
      if (!ids.has(control.id) && data.unavailableAgents?.includes(control.agentId)) {
        controls.push({ ...control, stale: true });
      }
    }
    renderControls(controls, false);
    const more = document.getElementById("live-continue-more");
    const extra = data.controlCount > data.limit ? `${data.controlCount - data.limit} more items available in Agents.` : "";
    if (more.dataset.message !== extra) {
      more.dataset.message = extra;
      more.replaceChildren(...(extra ? [extra, " ", link("Open Agents", "/agents", "ws-link")] : []));
    }
    for (const category of ["Money", "Agents", "Customers", "Costs"]) {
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
    snapshot = { ...data, controls };
    render();
  },
});
