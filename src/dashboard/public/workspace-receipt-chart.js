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
  const initialUrl = new URL(location.href);
  const parseDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "")) return null;
    const date = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value ? date : null;
  };
  const requestedDate = parseDate(initialUrl.searchParams.get("calendarDate"));
  const requestedMonth = /^\d{4}-\d{2}$/.test(initialUrl.searchParams.get("calendarMonth") ?? "")
    ? Date.parse(`${initialUrl.searchParams.get("calendarMonth")}-01T00:00:00Z`) : NaN;
  let month = Number.isFinite(requestedMonth) ? monthStart(requestedMonth) : monthStart(requestedDate ?? Date.now());
  const updateCalendarAddress = (start, date) => {
    const current = new URL(location.href);
    current.searchParams.set("tab", "overview");
    current.searchParams.set("calendarMonth", new Date(start).toISOString().slice(0, 7));
    if (date === null) current.searchParams.delete("calendarDate");
    else current.searchParams.set("calendarDate", new Date(date).toISOString().slice(0, 10));
    current.searchParams.delete("inspect");
    current.searchParams.delete("return");
    history.replaceState({ ...history.state, workspaceTab: history.state?.workspaceTab ?? "/finance" }, "", current.pathname + current.search + current.hash);
  };
  const validatedReturn = value => {
    if (!value?.startsWith("/finance?")) return null;
    let target;
    try { target = new URL(value, location.origin); } catch { return null; }
    const date = parseDate(target.searchParams.get("calendarDate"));
    const monthValue = target.searchParams.get("calendarMonth");
    if (target.origin !== location.origin || target.pathname !== "/finance" || target.searchParams.get("tab") !== "overview" ||
        target.searchParams.size !== 3 || !/^\d{4}-\d{2}$/.test(monthValue ?? "") || date === null ||
        new Date(date).toISOString().slice(0, 7) !== monthValue) return null;
    return target.pathname + target.search;
  };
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
    updateCalendarAddress(month, null);
    select(null);
  }, "quiet");
  const legend = el("div", "ws-calendar-legend",
    el("p", "", el("span", "ws-calendar-deposit"), "Confirmed deposit"),
    el("p", "", el("span", "ws-calendar-purchase"), "Purchase request"),
    summary, clear);
  const heading = el("h2", "", icon("calendar-dots"), "Calendar");
  heading.id = "finance-calendar-title";
  heading.tabIndex = -1;
  const calendar = card(inline(grow(heading),
    iconButton("arrow-left", "Previous month", () => { month = monthStart(month, -1); updateCalendarAddress(month, null); void draw(month); }),
    iconButton("arrow-right", "Next month", () => { month = monthStart(month, 1); updateCalendarAddress(month, null); void draw(month); })),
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
      href: item.kind === "deposit" && item.selectionId
        ? (() => {
            const monthValue = new Date(month).toISOString().slice(0, 7);
            const date = new Date(selection ?? item.date).toISOString().slice(0, 10);
            const query = new URLSearchParams({
              tab: "overview",
              calendarMonth: monthValue,
              calendarDate: date,
              inspect: item.selectionId,
              return: `/finance?tab=overview&calendarMonth=${monthValue}&calendarDate=${date}`,
            });
            return `/finance?${query}`;
          })()
        : `/finance?tab=${item.kind === "deposit" ? "invoices" : "purchases"}&agent=${encodeURIComponent(item.agent)}`,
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
        if (date < start || date >= end) {
          const nextMonth = monthStart(date);
          updateCalendarAddress(nextMonth, date);
          return draw(nextMonth, date);
        }
        for (const cell of days.children) cell.tabIndex = Number(cell.dataset.date) === date ? 0 : -1;
        updateCalendarAddress(month, date);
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
  void draw(month, requestedDate);
  const inspection = el("dialog", "home-inspection");
  inspection.classList.add("finance-receipt-inspection");
  inspection.setAttribute("aria-label", "Owner receipt details");
  main.append(inspection);
  let inspectionRequest = 0;
  let receiptContextValid = false;
  let changingPresentation = false;
  let activeSelectionToken = null;
  function restoreReceiptFocus(token, attempt = 0) {
    const opener = [...main.querySelectorAll("a[href]")].find(link => new URL(link.href).searchParams.get("inspect") === token);
    if (opener?.getClientRects().length) { opener.focus({ preventScroll: true }); return; }
    if (attempt < 4) requestAnimationFrame(() => restoreReceiptFocus(token, attempt + 1));
    else main.querySelector("#finance-calendar-title")?.focus({ preventScroll: true });
  }
  let pendingTab;
  inspection.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.defaultPrevented || !inspection.matches(":modal") || document.querySelector("dialog:modal") !== inspection) return;
    const controls = [...inspection.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
      .filter(node => !node.hidden && !node.closest("[hidden], [inert]") && node.getClientRects().length);
    if (controls.includes(document.activeElement)) pendingTab = { origin: document.activeElement, direction: event.shiftKey ? -1 : 1 };
  });
  document.addEventListener("keyup", event => {
    if (event.key !== "Tab" || !pendingTab) return;
    const pending = pendingTab;
    pendingTab = null;
    setTimeout(() => {
      if (!inspection.matches(":modal") || document.querySelector("dialog:modal") !== inspection) return;
      const controls = [...inspection.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
        .filter(node => !node.hidden && !node.closest("[hidden], [inert]") && node.getClientRects().length);
      if (controls.includes(document.activeElement)) return;
      const index = controls.indexOf(pending.origin);
      controls[index < 0 ? 0 : (index + pending.direction + controls.length) % controls.length]?.focus({ preventScroll: true });
    }, 0);
  });
  async function syncInspection() {
    if (main.getRootNode() !== document) return;
    const token = new URL(location.href).searchParams.get("inspect");
    const revision = ++inspectionRequest;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      if (token) { location.replace("/workspace#home-return"); return; }
      const returningToken = activeSelectionToken;
      activeSelectionToken = null;
      if (inspection.open) inspection.close();
      if (returningToken) requestAnimationFrame(() => restoreReceiptFocus(returningToken));
      return;
    }
    activeSelectionToken = token;
    receiptContextValid = false;
    inspection.replaceChildren(meta("Checking receipt…"));
    try {
      const receipt = await get(`/api/owner-receipts/${token}`);
      if (revision !== inspectionRequest || new URL(location.href).searchParams.get("inspect") !== token) return;
      const current = new URL(location.href);
      const selectedDate = current.searchParams.get("calendarDate");
      const selectedMonth = current.searchParams.get("calendarMonth");
      if ((selectedDate !== null && parseDate(selectedDate) !== midnight(receipt.receivedAt)) ||
          (selectedMonth !== null && (!/^\d{4}-\d{2}$/.test(selectedMonth) || selectedMonth !== new Date(receipt.receivedAt).toISOString().slice(0, 7))) ||
          (selectedMonth !== null && selectedDate === null)) throw new Error("Receipt context mismatch.");
      receiptContextValid = true;
      const close = action("Close", () => inspection.close(), "quiet");
      inspection.replaceChildren(el("header", "owner-home-panel-head", el("h2", "", "Owner receipt details"), close),
        el("p", "", "Verified"), el("dl", "owner-home-metrics",
          el("dt", "", "Confirmed amount"), el("dd", "", metricText(aud(receipt.amountCents))),
          el("dt", "", "Received"), el("dd", "", fullDate.format(receipt.receivedAt))));
      if (!inspection.open) {
        if (matchMedia("(max-width: 1199px)").matches) inspection.showModal();
        else inspection.show();
      }
      close.focus({ preventScroll: true });
    } catch {
      if (revision !== inspectionRequest) return;
      inspection.replaceChildren(el("header", "owner-home-panel-head", el("h2", "", "Owner receipt details"),
        action("Close", () => inspection.close(), "quiet")), el("p", "", "Receipt unavailable."));
      if (!inspection.open) {
        if (matchMedia("(max-width: 1199px)").matches) inspection.showModal();
        else inspection.show();
      }
    }
  }
  function adaptInspectionToViewport() {
    if (!inspection.open) return;
    const modal = matchMedia("(max-width: 1199px)").matches;
    if (modal === inspection.matches(":modal")) return;
    const close = inspection.querySelector('button[aria-label="Close"], button');
    const scroll = { x: window.scrollX, y: window.scrollY };
    changingPresentation = true;
    inspection.close();
    if (modal) {
      const drawer = document.querySelector("#ws-drawer");
      if (drawer?.open) drawer.close();
      inspection.showModal();
    } else inspection.show();
    close?.focus({ preventScroll: true });
    requestAnimationFrame(() => window.scrollTo(scroll.x, scroll.y));
    setTimeout(() => { changingPresentation = false; }, 0);
  }
  inspection.addEventListener("keydown", event => {
    if (event.key === "Escape" && !inspection.matches(":modal")) {
      event.preventDefault();
      inspection.close();
    }
  });
  inspection.addEventListener("close", () => {
    if (changingPresentation) return;
    const current = new URL(location.href);
    if (!current.searchParams.has("inspect")) return;
    const target = receiptContextValid ? validatedReturn(current.searchParams.get("return")) : null;
    const marker = history.state?.ownerReceiptSelection;
    if (target && marker?.token === current.searchParams.get("inspect") && marker.return === target) history.back();
    else location.replace("/workspace#home-return");
  });
  recordsList.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const anchor = event.target.closest("a[href]");
    if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
    const target = new URL(anchor.href);
    const token = target.searchParams.get("inspect");
    const returnTo = validatedReturn(target.searchParams.get("return"));
    if (target.origin !== location.origin || target.pathname !== "/finance" || !token || !returnTo) return;
    event.preventDefault();
    history.pushState({
      ...history.state,
      workspaceTab: history.state?.workspaceTab ?? "/finance",
      ownerReceiptSelection: { token, return: returnTo },
    }, "", target.pathname + target.search);
    void syncInspection();
  });
  window.addEventListener("popstate", () => { void syncInspection(); });
  window.addEventListener("resize", adaptInspectionToViewport);
  void syncInspection();
  watchVisible(() => { if (!calendar.contains(document.activeElement)) return draw(month, selection, true); }, main);
  return calendar;
}
