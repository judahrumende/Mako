import { metricText } from "./workspace-dom.js";
import { button, el } from "./workspace-ui.js";

const dayMs = 86_400_000;
const number = new Intl.NumberFormat();
const calendar = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const month = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const dateLabel = date => calendar.format(Date.parse(date));
const count = (value, partial) => partial && !value ? "Unavailable" : number.format(value);

function statistics(usage) {
  const metric = (label, value, note) => el("div", "", el("dt", "", label), el("dd", "", metricText(value)), note && el("dd", "pu-note", note));
  const peak = usage?.peak;
  return el("div", "pu-summary",
    el("dl", "pu-stats",
      metric("Lifetime tokens", usage ? count(usage.lifetime, usage.partial) : "Unavailable"),
      metric("Last 30 days", usage ? count(usage.last30, usage.recentPartial) : "Unavailable"),
      metric("Peak day", peak ? number.format(peak.total) : !usage || usage.partial ? "Unavailable" : "None",
        peak && dateLabel(peak.date))),
    el("div", "pu-note", usage?.partial
      ? "Partial history · Recorded tokens and highest recorded day only · UTC"
      : usage ? "Recorded tokens · UTC" : "Token history unavailable"));
}

function periods(usage, mode) {
  const recorded = new Map(usage.days.map(day => [day.date, day]));
  const start = Date.parse(usage.since);
  const end = Date.parse(usage.today);
  const first = start - new Date(start).getUTCDay() * dayMs;
  const last = end + (6 - new Date(end).getUTCDay()) * dayMs;
  const days = [];
  for (let time = first; time <= last; time += dayMs) {
    const date = new Date(time).toISOString().slice(0, 10);
    const day = recorded.get(date);
    let status = "";
    if (time < start) status = "Outside period";
    else if (time > end) status = "Future";
    else if (!day && usage.created && date < usage.created) status = "Before creation";
    else if (usage.gaps || day?.partial || (!usage.created && (!usage.first || date < usage.first))) {
      status = day?.total ? "Partial history" : "History unavailable";
    }
    days.push({ date, label: dateLabel(date), total: day?.total ?? 0, models: day?.models ?? [], status });
  }
  if (mode === "Daily") return days;

  const weeks = [];
  let total = 0;
  let incomplete = false;
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7).filter(day => day.date >= usage.since && day.date <= usage.today);
    const from = mode === "Weekly" ? week[0].date : usage.since;
    const date = week.at(-1).date;
    if (mode === "Weekly") {
      total = 0;
      incomplete = false;
    }
    total += week.reduce((sum, day) => sum + day.total, 0);
    incomplete ||= week.some(day => day.status && day.status !== "Before creation");
    const status = week.every(day => day.status === "Before creation") ? "Before creation"
      : incomplete ? total ? "Partial history" : "History unavailable" : "";
    const partial = week.length < 7 || date === usage.today || week.some(day => day.status === "Before creation");
    const label = `${dateLabel(from)} to ${dateLabel(date)}${partial ? " · Partial week" : ""}`;
    weeks.push({ date, label, total, status });
  }
  return weeks;
}

function describe(point) {
  const tokens = point.total || !point.status ? `${number.format(point.total)} tokens` : "";
  return [point.label + " UTC", tokens, point.status].filter(Boolean).join(" · ");
}

function breakdown(point) {
  if (!point.models?.length) return [];
  const split = key => point.models.every(model => model[key] == null) ? "Unavailable"
    : number.format(point.models.reduce((sum, model) => sum + (model[key] ?? 0), 0));
  return [
    el("div", "pu-note", `Input ${split("input")} · Output ${split("output")}`),
    ...point.models.map(model => el("div", "pu-model", el("span", "", model.model),
      el("span", "", count(model.total, model.partial)))),
  ];
}

function mount(chart) {
  let mode = "Daily";
  const views = ["Daily", "Weekly", "Cumulative"].map(label => {
    const item = el("ui-segmented-control-item", "pu-view", label);
    item.setAttribute("value", label);
    return item;
  });
  const controls = el("ui-segmented-control", "pu-views", ...views);
  controls.setAttribute("default-value", mode);
  controls.addEventListener("valuechange", event => {
    mode = event.detail.value;
    detail.hidePopover();
    draw(usage, true);
  });
  controls.setAttribute("aria-label", "Token activity view");
  const header = el("div", "pu-header", el("h2", "", "Token activity"), controls);
  const grid = el("div", "pu-grid");
  const months = el("div", "pu-months");
  const plot = el("div", "pu-plot", months, grid);
  const scroll = el("div", "pu-scroll", plot);
  const caption = el("div", "pu-note");
  const legend = el("div", "pu-key", "Less", ...[0, 1, 2, 3, 4].map(level => el("i", `pu-${level}`)), "More");
  const content = el("div", "");
  const back = button("Previous", () => move(-1));
  const next = button("Next", () => move(1));
  const close = button("Close", () => dismiss());
  const detail = el("div", "pu-detail", content, el("div", "pu-controls", back, next, close));
  detail.popover = "auto";
  detail.setAttribute("role", "group");
  detail.setAttribute("aria-label", "Token details");
  content.setAttribute("aria-live", "polite");
  chart.replaceChildren(header, scroll, el("div", "pu-footer", caption, legend), detail);

  let usage;
  let points = [];
  let selected = -1;
  function inspect(index, refresh = false) {
    const point = points[index];
    if (!point) return;
    if (grid.children[selected]) grid.children[selected].tabIndex = -1;
    selected = index;
    const cell = grid.children[index];
    cell.tabIndex = 0;
    if (!refresh) cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    content.replaceChildren(el("strong", "", describe(point)), ...breakdown(point));
    back.disabled = index === 0;
    next.disabled = index === points.length - 1;
    if (!detail.matches(":popover-open")) detail.showPopover({ source: cell });
    const rect = cell.getBoundingClientRect();
    const top = rect.top - detail.offsetHeight - 8;
    detail.style.left = `${Math.max(8, Math.min(rect.left - detail.offsetWidth / 2, innerWidth - detail.offsetWidth - 8))}px`;
    detail.style.top = `${top >= 8 ? top : Math.max(8, Math.min(rect.bottom + 8, innerHeight - detail.offsetHeight - 8))}px`;
  }
  function move(delta) {
    inspect(selected + delta);
  }
  function dismiss() {
    detail.hidePopover();
    grid.children[selected]?.focus();
  }
  detail.onkeydown = event => {
    if (event.key === "Escape") dismiss();
  };
  grid.onkeydown = event => {
    const step = mode === "Daily" ? 7 : 1;
    const delta = { ArrowLeft: -step, ArrowRight: step, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!delta) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(points.length - 1, selected + delta));
    grid.children[index].focus();
    inspect(index);
  };

  function draw(data, reset = false) {
    usage = data;
    controls.toggleAttribute("disabled", !usage);
    if (!usage) {
      detail.hidePopover();
      scroll.hidden = legend.hidden = true;
      caption.textContent = "Token history unavailable.";
      return;
    }
    const daily = mode === "Daily";
    const key = !reset && points[selected]?.date;
    const focused = grid.contains(document.activeElement);
    const open = detail.matches(":popover-open");
    points = periods(usage, mode);
    selected = points.findIndex(point => point.date === key);
    if (selected < 0) selected = daily ? points.findIndex(point => point.date === usage.today) : points.length - 1;
    const peak = Math.max(1, ...points.map(point => point.total));
    const columns = daily ? points.length / 7 : points.length;
    plot.style.setProperty("--weeks", columns);
    plot.classList.toggle("pu-bars", !daily);
    scroll.hidden = false;
    legend.hidden = !daily;
    const labels = [];
    for (let i = 0; i < columns - 1; i++) {
      const date = points[daily ? i * 7 : i].date;
      if (Number(date.slice(-2)) > 7) continue;
      const label = el("span", "", month.format(Date.parse(date)));
      label.style.gridColumn = `${i + 1} / span 2`;
      labels.push(label);
    }
    months.replaceChildren(...labels);
    const cells = points.map((point, index) => {
      const ratio = point.total / peak;
      const level = Math.ceil(4 * Math.sqrt(ratio));
      const cell = grid.children[index] ?? button("", () => inspect(index));
      cell.className = `pu-cell pu-${level}`;
      if (point.status) cell.dataset.status = point.status;
      else delete cell.dataset.status;
      cell.tabIndex = index === selected ? 0 : -1;
      cell.setAttribute("aria-label", describe(point));
      if (!daily) cell.style.setProperty("--bar", `${ratio * 100}%`);
      return cell;
    });
    if (cells.length !== grid.childElementCount) grid.replaceChildren(...cells);
    if (focused) grid.children[selected].focus({ preventScroll: true });
    if (!key || reset) scroll.scrollLeft = scroll.scrollWidth;
    if (open) inspect(selected, true);
    const total = usage.days.reduce((sum, day) => sum + day.total, 0);
    const incomplete = points.some(point => ["Partial history", "History unavailable"].includes(point.status));
    const summary = total ? `${number.format(total)} recorded tokens` : incomplete ? "Incomplete history" : "No recorded tokens";
    caption.textContent = `${summary} · Last 12 months · UTC${total && incomplete ? " · Partial history" : ""}`;
  }
  return draw;
}

const charts = new WeakMap();
export function renderUsage(stats, chart, usage) {
  stats.replaceChildren(statistics(usage));
  if (!charts.has(chart)) charts.set(chart, mount(chart));
  charts.get(chart)(usage);
}
