import { aud, el, get, row, rowList } from "./workspace-ui.js";
import { audNumber } from "./workspace-numbers.js";
import { action, card, grow, icon, iconButton, meta, row as inline } from "./workspace-library.js";

const trendDate = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "full" });
const monthFormat = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "long", year: "numeric" });
const recordTime = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayMs = 86_400_000;
const midnight = time => Math.floor(time / dayMs) * dayMs;
const monthStart = (time, offset = 0) => {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
};

export function financeCalendar() {
  let month = monthStart(Date.now());
  let request = 0;
  const caption = meta("");
  caption.setAttribute("aria-live", "polite");
  const weekdays = el("div", "finance-weekdays",
    ...["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => el("span", "", day)));
  const days = el("div", "finance-calendar-days");
  const summary = el("div", "ws-calendar-summary");
  summary.setAttribute("role", "status");
  const recordsList = el("div", "ws-calendar-records");
  const clear = action("Show whole month", () => {
    days.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    select(null);
  }, "quiet");
  const legend = el("div", "ws-calendar-legend",
    el("p", "", el("span", "ws-calendar-deposit"), "Confirmed deposit"),
    el("p", "", el("span", "ws-calendar-purchase"), "Purchase request"),
    summary, clear);
  const heading = el("h2", "", icon("calendar-dots"), "Calendar");
  heading.id = "finance-calendar-title";
  const calendar = card(inline(grow(heading),
    iconButton("arrow-left", "Previous month", () => draw(monthStart(month, -1))),
    iconButton("arrow-right", "Next month", () => draw(monthStart(month, 1)))),
    caption, el("div", "calendar-body", el("div", "", weekdays, days), legend), recordsList);
  calendar.id = "calendar";
  calendar.classList.add("finance-calendar-card");
  calendar.setAttribute("aria-labelledby", heading.id);
  let records = [];
  let more = false;
  const byDay = new Map();

  function select(date) {
    const whole = date === null;
    const visible = whole ? records : byDay.get(date) ?? [];
    clear.hidden = whole;
    for (const cell of days.children) {
      cell.setAttribute("aria-pressed", String(!whole && Number(cell.dataset.date) === date));
    }
    const received = visible.reduce((sum, item) => item.kind === "deposit" ? sum + item.amountCents : sum, 0);
    summary.replaceChildren(
      ...(whole ? [] : [el("strong", "", fullDate.format(date))]),
      whole && !records.length ? meta("No dated records this month.") :
        el("div", "ws-calendar-amount", meta(whole ? "Received this month" : "Received this day"),
          el("strong", "", more ? "Incomplete" : aud(received))),
      ...(more ? [meta("Only the first 300 records are shown. Totals are unavailable.")] :
        whole && !records.length ? [] : [meta("Dates shown in UTC.")]));
    recordsList.replaceChildren();
    if (visible.length) recordsList.append(rowList(visible.map(item => row({
      title: item.kind === "deposit" ? "Confirmed deposit" : "Purchase requested",
      subtitle: `${recordTime.format(item.date)} UTC · ${item.agent}`,
      href: `/finance?tab=${item.kind === "deposit" ? "invoices" : "purchases"}&agent=${encodeURIComponent(item.agent)}`,
      end: meta(aud(item.amountCents)),
    })), ""));
  }

  async function draw(start, selected = null) {
    const revision = ++request;
    month = start;
    const end = monthStart(start, 1);
    caption.textContent = monthFormat.format(start);
    days.replaceChildren();
    recordsList.replaceChildren();
    clear.hidden = true;
    summary.replaceChildren(meta("Loading dated records…"));
    try {
      const data = await get(`/api/finance-calendar?start=${start}&end=${end}`);
      if (revision !== request) return;
      records = data.records;
      more = data.more;
      byDay.clear();
      for (const item of records) {
        const key = midnight(item.date);
        if (!byDay.has(key)) byDay.set(key, []);
        byDay.get(key).push(item);
      }
      const today = midnight(Date.now());
      const first = start - ((new Date(start).getUTCDay() + 6) % 7) * dayMs;
      const focusDay = selected ?? (monthStart(today) === start ? today : start);
      function choose(date) {
        if (date < start || date >= end) return draw(monthStart(date), date);
        for (const cell of days.children) cell.tabIndex = Number(cell.dataset.date) === date ? 0 : -1;
        select(date);
      }
      for (let i = 0; i < 42; i++) {
        const date = first + i * dayMs;
        const items = byDay.get(date) ?? [];
        const cell = action("", () => choose(date), "calendar");
        cell.classList.add("finance-calendar-day");
        cell.dataset.date = String(date);
        cell.tabIndex = date === focusDay ? 0 : -1;
        if (date < start || date >= end) cell.classList.add("outside");
        if (date === today) cell.setAttribute("aria-current", "date");
        const marks = el("span", "ws-calendar-marks");
        const description = [fullDate.format(date)];
        for (const kind of ["deposit", "purchase"]) {
          const count = items.filter(item => item.kind === kind).length;
          if (!count) continue;
          marks.append(el("span", `ws-calendar-${kind}`));
          description.push(`${kind === "deposit" ? "Confirmed deposits" : "Purchase requests"}: ${count}`);
        }
        cell.setAttribute("aria-label", description.join(", "));
        cell.append(el("span", "ws-calendar-number", String(new Date(date).getUTCDate())), marks);
        cell.addEventListener("keydown", event => {
          const offset = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7}[event.key];
          if (!offset) return;
          event.preventDefault();
          choose(date + offset * dayMs);
          days.querySelector('[tabindex="0"]')?.focus();
        });
        days.append(cell);
      }
      select(selected);
      if (selected !== null) days.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
    } catch {
      if (revision !== request) return;
      summary.replaceChildren(meta("Couldn’t check this month."), action("Try again", () => draw(start, selected)));
    }
  }
  void draw(month);
  return calendar;
}

export function receiptLine(points, selectedDate) {
  const max = Math.max(0, ...points.map(point => point.cents));
  const total = points.reduce((sum, point) => sum + point.cents, 0);
  const period = el("p", "ws-meta", `${trendDate.format(points[0].date)} to ${trendDate.format(points.at(-1).date)} (UTC)`);
  const lastDeposit = points.findLastIndex(point => point.cents > 0);
  const selected = points.findIndex(point => point.date === selectedDate);
  const initial = selected >= 0 ? selected : lastDeposit < 0 ? points.length - 1 : lastDeposit;
  let current;
  function pick(index) {
    if (current === index) return;
    current = index;
    const point = points[index];
    selector.value = String(index);
    date.textContent = `${trendDate.format(point.date)} · `;
    selector.setAttribute("aria-valuetext", date.textContent + aud(point.cents));
    audNumber(point.cents, value);
    cursor.setAttribute("d", `M${x(index)} 8 V130`);
    marker.setAttribute("cx", String(x(index)));
    marker.setAttribute("cy", String(y(index)));
  }
  if (max === 0) {
    return el("div", "ws-receipt-plot",
      el("p", "ws-money-value", aud(total)), period,
      el("p", "ws-meta", "No confirmed deposits in this period."));
  }
  const chart = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  chart.setAttribute("viewBox", "0 0 640 140");
  chart.setAttribute("preserveAspectRatio", "none");
  chart.setAttribute("aria-hidden", "true");
  const shape = (name, className) => {
    const item = document.createElementNS(chart.namespaceURI, name);
    item.setAttribute("class", className);
    chart.append(item);
    return item;
  };
  const x = index => 8 + index / Math.max(1, points.length - 1) * 624;
  const y = index => 130 - points[index].cents / max * 120;
  shape("path", "ws-chart-guide").setAttribute("d", "M8 130 H632");
  const line = shape("polyline", "ws-receipt-line");
  line.setAttribute("points", points.map((_, index) => `${x(index)},${y(index)}`).join(" "));
  const cursor = shape("path", "ws-receipt-cursor");
  const marker = shape("circle", "ws-receipt-marker");
  marker.setAttribute("r", "4");
  const selector = el("input");
  selector.type = "range";
  selector.min = "0";
  selector.max = String(points.length - 1);
  selector.setAttribute("aria-label", "Day on the money received chart");
  const date = el("span");
  const value = el("span");
  const amount = el("output", "ws-receipt-value", date, value);
  selector.addEventListener("input", () => pick(selector.valueAsNumber));
  function scrub(event) {
    const box = chart.getBoundingClientRect();
    const position = (event.clientX - box.left) / box.width * 640;
    pick(Math.max(0, Math.min(points.length - 1, Math.round((position - 8) / 624 * (points.length - 1)))));
  }
  chart.addEventListener("pointerdown", scrub);
  chart.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" || event.buttons === 1) scrub(event);
  });
  pick(initial);
  return el("div", "ws-receipt-plot",
    el("p", "ws-money-value", aud(total)),
    period,
    el("div", "ws-chart-axes", el("div", "ws-chart-scale", el("span", "", aud(max)), el("span", "", aud(0))),
      el("div", "", chart, el("div", "ws-chart-dates",
        el("span", "", trendDate.format(points[0].date)), el("span", "", trendDate.format(points.at(-1).date))))),
    el("label", "ws-receipt-picker", "Explore by day", selector, amount));
}
