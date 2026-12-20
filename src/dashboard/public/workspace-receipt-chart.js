import { metricText } from "./workspace-dom.js";
import { liveInterval, watchVisible, aud, el, get, row, rowList } from "./workspace-ui.js";
export { receiptLine } from "./workspace-numbers.js";
import { action, card, grow, icon, iconButton, meta, row as inline } from "./workspace-library.js";

// A parked chart can reuse the most recent observation. Activation and
// every visible refresh still read fresh figures from the local server.
const trends = new Map();
export function receiptTrend(days, scope) {
  const recent = trends.get(days);
  if (scope.getRootNode() !== document && recent && performance.now() - recent.at < liveInterval) return recent.read;
  const read = get(`/api/finance-receipts-trend?days=${days}`);
  const entry = { read, at: performance.now() };
  trends.set(days, entry);
  read.catch(() => { if (trends.get(days) === entry) trends.delete(days); });
  return read;
}

const fullDate = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "full" });
const monthFormat = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "long", year: "numeric" });
const recordTime = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayMs = 86_400_000;
const midnight = time => Math.floor(time / dayMs) * dayMs;
const monthStart = (time, offset = 0) => {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1);
};

export function financeCalendar(main) {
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

  let selection = null;
  let snapshot;
  function select(date) {
    selection = date;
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
          el("strong", "", more ? "Incomplete" : metricText(aud(received)))),
      ...(more ? [meta("Only the first 300 records are shown. Totals are unavailable.")] :
        whole && !records.length ? [] : [meta("Dates shown in UTC.")]));
    recordsList.replaceChildren();
    if (visible.length) recordsList.append(rowList(visible.map(item => row({
      title: item.kind === "deposit" ? "Confirmed deposit" : "Purchase requested",
      subtitle: `${recordTime.format(item.date)} UTC · ${item.agent}`,
      href: `/finance?tab=${item.kind === "deposit" ? "invoices" : "purchases"}&agent=${encodeURIComponent(item.agent)}`,
      end: meta(metricText(aud(item.amountCents))),
    })), ""));
  }

  async function draw(start, selected = null, background = false) {
    const revision = ++request;
    month = start;
    const end = monthStart(start, 1);
    caption.textContent = monthFormat.format(start);
    if (!background) {
      days.replaceChildren();
      recordsList.replaceChildren();
      clear.hidden = true;
      summary.replaceChildren(meta("Loading dated records…"));
    }
    try {
      const data = await get(`/api/finance-calendar?start=${start}&end=${end}`);
      if (revision !== request) return;
      const key = JSON.stringify([start, data.records, data.more]);
      if (background && key === snapshot) return;
      snapshot = key;
      if (background) {
        selected = selection;
        days.replaceChildren();
      }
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
      if (!background && selected !== null) days.querySelector('[tabindex="0"]')?.focus({ preventScroll: true });
    } catch {
      if (revision !== request) return;
      snapshot = undefined;
      summary.replaceChildren(meta("Couldn’t check this month."), action("Try again", () => draw(start, selected)));
    }
  }
  void draw(month);
  watchVisible(() => { if (!calendar.contains(document.activeElement)) return draw(month, selection, true); }, main);
  return calendar;
}
