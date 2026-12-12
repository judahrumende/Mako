import { action, label, meta, stack, toggle } from "./workspace-library.js";
import { rememberScope } from "./workspace-live-preferences.js";
import { aud, el, recordedTime } from "./workspace-ui.js";

export function svg(tag, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

const percent = value => `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
const strokes = [
  ["solid", "var(--ws-ink)", "none"],
  ["dashed", "var(--info)", "10 5"],
  ["dotted", "var(--success)", "2 4"],
  ["dash-dot", "var(--warning)", "10 4 2 4"],
];

export function mountComparison(single, bindInspection) {
  const url = new URL(location.href);
  const selected = new Set(url.searchParams.getAll("compare").filter(Boolean).slice(0, strokes.length));
  const scope = meta("");
  const status = meta("");
  status.role = "status";
  const choices = el("div", "live-choices");
  const legend = stack();
  const graph = el("div", "live-graph");
  const scale = el("div", "live-scale");
  const axis = el("div", "live-axis");
  const cursor = el("div", "live-cursor");
  cursor.tabIndex = 0;
  cursor.role = "slider";
  const view = { cursor, vertical: el("div", "live-vertical"), readout: el("span", "live-readout") };
  const chart = el("div", "live-plot", graph, cursor, view.vertical, scale, view.readout);
  const panel = stack(label("Funds performance comparison"), scope, meta(`Choose up to ${strokes.length} businesses.`),
    choices, legend, status, chart, axis,
    meta("Each percentage uses that Business’s positive opening funds. Deposits and withdrawals don’t count. Worker funds track net payments and expenses since creation, not allocations."));
  let data;
  let period;
  let stale = false;
  let roster;
  const button = action("", () => {
    if (panel.hidden) {
      const current = new URL(location.href).searchParams.get("business");
      if (current) selected.add(current);
    } else {
      selected.clear();
      view.selected = undefined;
    }
    roster = undefined;
    show(panel.hidden);
    save();
    rememberScope();
  });

  function save() {
    const url = new URL(location.href);
    url.searchParams.delete("compare");
    if (!panel.hidden) {
      if (!selected.size) url.searchParams.append("compare", "");
      for (const id of selected) url.searchParams.append("compare", id);
    }
    history.replaceState(history.state, "", url);
  }

  function show(active) {
    button.textContent = active ? "Exit comparison" : "Compare businesses";
    button.setAttribute("aria-expanded", String(active));
    panel.hidden = !active;
    single.hidden = active;
    render();
  }

  function render() {
    const workers = data?.rows.filter(worker => worker.agentId !== null) ?? [];
    button.hidden = panel.hidden && !workers.length;
    if (panel.hidden) return;
    scope.textContent = `Totals, Working now and activity feed: ${document.getElementById("live-scope").textContent}`;
    legend.replaceChildren();
    status.textContent = stale ? `Comparison unavailable.${data ? ` Last confirmed ${recordedTime(data.checkedAt)}.` : ""} Retrying…` : "";
    if (!data) {
      chart.hidden = axis.hidden = true;
      if (!stale) status.textContent = "Checking performance…";
      return;
    }
    const names = JSON.stringify(workers.map(worker => [worker.agentId, worker.name]));
    if (names !== roster) {
      roster = names;
      const ids = new Set(workers.map(worker => worker.agentId));
      const hadSelection = selected.size > 0;
      for (const id of selected) if (!ids.has(id)) selected.delete(id);
      if (hadSelection && !selected.size) {
        show(false);
        save();
        return;
      }
      save();
      choices.replaceChildren(...workers.map(({ name, agentId }) => toggle(name, selected.has(agentId), checked => {
        if (checked) selected.add(agentId);
        else selected.delete(agentId);
        save();
        rememberScope();
        render();
      })));
    }
    const lines = [];
    for (const worker of workers) {
      if (!selected.has(worker.agentId)) continue;
      const { name, openingCents, performancePercent, coverage } = worker;
      if (coverage !== "complete" || performancePercent === null) {
        const reason = coverage !== "complete" ? "incomplete history" : "opening funds not positive";
        legend.append(meta(`${name} · Percentage unavailable · ${reason}`));
        continue;
      }
      const [style, stroke, dash] = strokes[lines.length];
      const sample = svg("svg", { width: 36, height: 8, "aria-hidden": true });
      sample.append(svg("path", { d: "M0 4H36", stroke, "stroke-width": 2, "stroke-dasharray": dash }));
      legend.append(el("div", "ar-row", sample, meta(`${name} · ${percent(performancePercent)} · ${style} · Opening ${aud(openingCents)}`)));
      lines.push({ ...worker, stroke, dash });
    }
    for (const input of choices.querySelectorAll("input")) input.disabled = !input.checked && selected.size >= strokes.length;
    chart.hidden = axis.hidden = !lines.length;
    if (lines.length) draw(lines);
  }

  function draw(lines) {
    const { from: start, checkedAt: end } = data;
    const times = new Set();
    let low = 0;
    let high = 0;
    for (const { series } of lines) {
      for (const point of series) {
        times.add(point.at);
        low = Math.min(low, point.performancePercent);
        high = Math.max(high, point.performancePercent);
      }
    }
    const x = at => 100 * (at - start) / Math.max(1, end - start);
    const y = value => low === high ? 50 : 90 - 74 * (value - low) / (high - low);
    const name = `Funds performance · ${period}`;
    const image = svg("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", role: "img",
      "aria-label": `${name} by confirmation time for ${lines.map(line => line.name).join(", ")}` });
    for (const { series, stroke, dash } of lines) {
      const steps = series.map(point => `H${x(point.at)}V${y(point.performancePercent)}`);
      image.append(svg("path", { d: `M0 ${y(0)}${steps.join("")}`, stroke, "stroke-dasharray": dash }));
    }
    graph.replaceChildren(image);
    scale.replaceChildren(meta(`High ${percent(high)}`), meta(`Low ${percent(low)}`));
    axis.replaceChildren(meta(recordedTime(start)), meta(recordedTime(end)));
    const points = Array.from(times, at => ({ at })).sort((a, b) => a.at - b.at);
    const describe = at => ({
      text: lines.map(({ name, series }) =>
        `${name} ${percent(series.findLast(point => point.at <= at).performancePercent)}`).join(" · "),
    });
    bindInspection(view, { points, name, start, end, x, describe });
  }

  window.addEventListener("live:period", event => {
    if (period === event.detail.period) return;
    period = event.detail.period;
    data = undefined;
    view.selected = undefined;
    stale = false;
    render();
  });
  window.addEventListener("live:watchlist", event => {
    if (event.detail.period !== period) return;
    stale = !event.detail.data;
    if (!stale) data = event.detail.data;
    render();
  });
  window.addEventListener("live:business", render);
  show(url.searchParams.has("compare"));
  const controls = stack(button, panel);
  controls.classList.add("live-comparison");
  return controls;
}
