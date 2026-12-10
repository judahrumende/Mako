const dayMs = 86_400_000;
const weekday = new Intl.DateTimeFormat("en-AU", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
export const dateLabel = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const toDate = (key) => new Date(key + "T00:00:00Z");
const keyOf = (date) => date.toISOString().slice(0, 10);
const addDays = (key, offset) => keyOf(new Date(+toDate(key) + offset * dayMs));
const trend = (net) => net > 0 ? "up" : net < 0 ? "down" : "flat";

export function dailyLedger(agents) {
  const dates = new Map();
  for (const { ledger } of agents) {
    for (const entry of ledger) {
      const day = dates.get(entry.date) ?? { revenue: 0, spent: 0 };
      if (entry.kind === "revenue" && entry.status === "settled") day.revenue += entry.amountCents;
      if (entry.kind === "cost") day.spent += entry.amountCents;
      dates.set(entry.date, day);
    }
  }
  return [...dates].sort(([a], [b]) => a.localeCompare(b));
}

export function dayTotals(ledger, key, asOf) {
  if (key > asOf) return null;
  const daily = ledger.find(([date]) => date === key)?.[1];
  const { revenue = 0, spent = 0 } = daily ?? {};
  const total = ledger.reduce((sum, [date, entry]) => date <= key ? sum + entry.revenue - entry.spent : sum, 0);
  return { revenue, spent, total, net: revenue - spent, hasActivity: Boolean(daily) };
}

function financeSeries(ledger, asOf, span) {
  const start = addDays(asOf, 1 - span);
  const days = new Map(ledger);
  let revenue = 0;
  let spent = 0;
  for (const [date, amounts] of ledger) {
    if (date >= start) break;
    revenue += amounts.revenue;
    spent += amounts.spent;
  }
  const points = Array.from({ length: span }, (_, i) => {
    const amounts = days.get(addDays(start, i));
    revenue += amounts?.revenue ?? 0;
    spent += amounts?.spent ?? 0;
    return { revenue, spent, profit: revenue - spent };
  });
  return { points, start };
}

const seriesNames = ["revenue", "spent", "profit"];

function smoothPath(coords) {
  const [[firstX, firstY], ...rest] = coords;
  let path = `M${firstX} ${firstY}`;
  let previousX = firstX;
  let previousY = firstY;
  for (const [x, y] of rest) {
    const handle = (x - previousX) / 3;
    path += `C${previousX + handle} ${previousY} ${x - handle} ${y} ${x} ${y}`;
    previousX = x;
    previousY = y;
  }
  return path;
}

export function createFinanceView(agents, asOf, money) {
  const query = (selector) => document.querySelector(selector);
  const ledger = dailyLedger(agents);
  const grid = query("#calendar-days");
  const preview = query("#calendar-preview");
  const chart = query("#revenue-chart");
  const dateControl = query("#trend-date-control");
  const dateReadout = query("#trend-date-label");
  const cursor = query("#trend-cursor");
  const seriesNodes = seriesNames.map((name) => ({
    name,
    line: query(`#${name}-line`),
    point: query(`#${name}-point`),
    value: query(`#trend-${name}`),
  }));
  let selected = asOf;
  let shown = "";
  let month = toDate(asOf.slice(0, 7) + "-01");
  let span = 30;
  let trendData;

  function drawTrend() {
    const { points, start } = financeSeries(ledger, asOf, span);
    const values = points.flatMap(({ revenue, spent, profit }) => [revenue, spent, profit]);
    const bottom = Math.floor(Math.min(0, ...values) / 400) * 400;
    const top = Math.ceil(Math.max(400, ...values) / 400) * 400;
    const y = (amount) => 144 - (amount - bottom) * 136 / (top - bottom);
    const x = (index) => index * 600 / (span - 1);
    trendData = { points, start, x, y };
    for (const { name, line } of seriesNodes) {
      line.setAttribute("d", smoothPath(points.map((point, index) => [x(index), y(point[name])])));
    }
    query("#trend-zero").setAttribute("d", `M0 ${y(0)}H600`);
    query("#trend-scale").replaceChildren(...Array.from({ length: 5 }, (_, i) => {
      const label = document.createElement("span");
      label.textContent = money(top - i * (top - bottom) / 4).replace(/\.00$/, "");
      return label;
    }));
    const { revenue, spent, profit } = points.at(-1);
    chart.setAttribute("aria-label", `Cumulative portfolio finances over the last ${span} days. Ends at ${money(revenue)} revenue, ${money(spent)} spent, and ${money(profit)} profit.`);
    query("#revenue-start").textContent = dateLabel.format(toDate(start));
    query("#revenue-middle").textContent = dateLabel.format(toDate(addDays(start, Math.floor((span - 1) / 2))));
    query("#revenue-end").textContent = dateLabel.format(toDate(asOf));
    for (const button of query("#revenue-periods").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(Number(button.value) === span));
    }
    dateControl.max = String(span - 1);
    showTrendPoint(span - 1);
  }

  function showTrendPoint(index) {
    const { points, start, x, y } = trendData;
    const key = addDays(start, index);
    const date = toDate(key);
    const position = x(index);
    const point = points[index];
    cursor.setAttribute("d", `M${position} 8V144`);
    dateControl.value = String(index);
    dateReadout.dateTime = key;
    dateReadout.textContent = dateLabel.format(date);
    for (const { name, point: marker, value } of seriesNodes) {
      marker.setAttribute("d", `M${position} ${y(point[name])}h0`);
      value.textContent = money(point[name]);
    }
    dateControl.setAttribute("aria-valuetext", `${weekday.format(date)}, revenue ${money(point.revenue)}, spent ${money(point.spent)}, profit ${money(point.profit)}`);
  }

  function showDay(key) {
    if (key === shown) return;
    shown = key;
    const amounts = dayTotals(ledger, key, asOf);
    preview.querySelector("h3").textContent = weekday.format(toDate(key));
    preview.querySelector(".calendar-empty").hidden = Boolean(amounts);
    preview.querySelector("dl").hidden = !amounts;
    if (amounts) {
      const { total, net, revenue, spent } = amounts;
      const signed = (amount) => amount > 0 ? `+${money(amount)}` : money(amount);
      for (const [field, amount] of Object.entries({ total, net, revenue, spent })) {
        const node = preview.querySelector(`[data-amount="${field}"]`);
        node.textContent = field === "net" ? signed(amount) : money(amount);
        if (field === "net" || field === "total") node.dataset.trend = trend(amount);
      }
    }
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      preview.getAnimations().forEach((animation) => animation.cancel());
      preview.animate([{ opacity: 0.55, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 150, easing: "ease-out" });
    }
  }

  function drawMonth() {
    query("#calendar-month").textContent = monthLabel.format(month);
    const key = keyOf(month);
    const offset = (month.getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
    const count = Math.ceil((offset + days) / 7) * 7;
    grid.replaceChildren(...Array.from({ length: count }, (_, i) => {
      const day = addDays(key, i - offset);
      const date = toDate(day);
      const amounts = dayTotals(ledger, day, asOf);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "calendar-day";
      button.dataset.day = day;
      button.textContent = date.getUTCDate();
      button.classList.toggle("outside", date.getUTCMonth() !== month.getUTCMonth());
      if (day === asOf) button.setAttribute("aria-current", "date");
      if (amounts?.hasActivity) button.dataset.trend = trend(amounts.net);
      button.setAttribute("aria-pressed", String(day === selected));
      const description = amounts ? `, day net ${money(amounts.net)}, running total ${money(amounts.total)}` : ", no data for this day";
      button.setAttribute("aria-label", weekday.format(date) + description);
      button.addEventListener("pointerenter", () => showDay(day));
      button.addEventListener("focus", () => showDay(day));
      button.addEventListener("click", () => {
        grid.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
        selected = day;
        button.setAttribute("aria-pressed", "true");
        showDay(day);
      });
      return button;
    }));
    showDay(selected);
  }

  query("#revenue-periods").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    span = Number(button.value);
    drawTrend();
  });
  dateControl.addEventListener("input", () => showTrendPoint(dateControl.valueAsNumber));
  const inspectPointer = (event) => {
    const { left, width } = chart.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - left) / width));
    const index = Math.round(fraction * (span - 1));
    if (index !== dateControl.valueAsNumber) showTrendPoint(index);
  };
  chart.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") inspectPointer(event);
  });
  chart.addEventListener("click", inspectPointer);
  for (const [selector, direction] of [["#calendar-prev", -1], ["#calendar-next", 1]]) {
    query(selector).addEventListener("click", () => {
      month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + direction, 1));
      selected = keyOf(month).slice(0, 7) === asOf.slice(0, 7) ? asOf : keyOf(month);
      drawMonth();
    });
  }
  grid.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") showDay(selected);
  });
  drawTrend();
  drawMonth();
}
