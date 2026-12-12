import { action, disclosure, label, meta, row } from "./workspace-library.js";
import { aud, el, jobPath, link } from "./workspace-ui.js";

const kinds = {
  deposit: ["Deposit", "↓", "capital-blue"],
  withdrawal: ["Withdrawal", "↑", "capital-blue"],
  payment: ["Payment", "+", "success"],
  reversal: ["Payment reversed", "↶", "danger"],
  expense: ["Paid expense", "−", "danger"],
  milestone: ["Revenue milestone", "★", "ac-working"],
};
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function showRecord(preview, event, text, when) {
  preview.hidden = false;
  preview.replaceChildren(row(label(text), meta(when), event.reason ? meta(event.reason) : null));
  if (event.type === "milestone") {
    preview.append(link("Revenue goal", event.href));
    return;
  }
  const query = new URL(event.href, location.origin).searchParams;
  preview.append(disclosure("Financial record", meta(event.reference || event.id),
    meta(`${new Date(event.at).toISOString()} · ${event.agentId ?? "Fleet"} · ${aud(event.amountCents)}`)));
  if (query.has("invoice")) preview.append(link("Invoice", event.href));
  if (query.has("purchase")) preview.append(link("Purchase", event.href));
  if (event.job) preview.append(link("Open job", jobPath(event.job.agent, event.job.id)));
}

export function financialMarkers(chart) {
  const ticks = el("div", "live-ticks");
  chart.append(ticks);
  const controls = el("div", "live-markers");
  controls.role = "group";
  controls.setAttribute("aria-label", "Financial events");
  const preview = el("section", "live-preview");
  preview.setAttribute("aria-label", "Event details");
  preview.onkeydown = event => {
    if (event.key === "Escape") controls.querySelector("[aria-current]")?.focus();
  };
  const panel = el("div", "live-events", controls, preview);
  let selected;
  let signature;

  function clear() {
    panel.hidden = preview.hidden = true;
    controls.replaceChildren();
    ticks.replaceChildren();
    signature = selected = undefined;
  }

  function update(data, field, start, x) {
    const events = data.events.filter(event => event.at >= start && event.type !== "opening" &&
      (field === "fundsCents" || event.type === "payment" || event.type === "reversal"));
    for (const goal of data.milestones ?? []) {
      if (goal.at >= start) events.push(goal);
    }
    events.sort((a, b) => a.at - b.at);
    if (!events.length) return clear();
    const next = JSON.stringify(events);
    if (signature !== next) {
      const previous = selected;
      clear();
      signature = next;
      panel.hidden = false;
      for (const event of events) {
        const [title, symbol, tone] = kinds[event.type];
        const text = `${title} · ${aud(event.amountCents)}`;
        const when = time.format(event.at);
        const tick = el("span", "");
        const button = action(symbol, click => {
          show();
          if (click.detail === 0) preview.querySelector("summary, a").focus();
        }, "quiet");
        button.setAttribute("aria-label", [text, when, event.reason, event.reference].filter(Boolean).join(" · "));
        button.style.color = tick.style.color = `var(--${tone})`;
        button.onfocus = show;
        button.onpointerenter = show;
        controls.append(button);
        ticks.append(tick);
        function show() {
          if (selected === event.id) return;
          selected = event.id;
          controls.querySelector("[aria-current]")?.removeAttribute("aria-current");
          ticks.querySelector("[data-current]")?.removeAttribute("data-current");
          button.setAttribute("aria-current", "true");
          tick.dataset.current = "";
          showRecord(preview, event, text, when);
        }
        if (previous === event.id) show();
      }
    }
    events.forEach((event, index) => {
      const left = `${x(event.at)}%`;
      ticks.children[index].style.left = left;
      controls.children[index].style.left = `clamp(0px, ${left} - var(--marker-size) / 2, 100% - var(--marker-size))`;
    });
    arrange();
  }

  function arrange() {
    const buttons = Array.from(controls.children);
    const left = buttons.map(button => button.offsetLeft);
    const width = buttons[0]?.offsetWidth ?? 0;
    let lanes = 0;
    let first = 0;
    if (!width) return;
    left.forEach((position, index) => {
      while (position - left[first] >= width) first++;
      lanes = Math.max(lanes, index - first + 1);
    });
    buttons.forEach((button, index) => {
      button.style.top = `calc(${index % lanes} * var(--marker-size))`;
    });
    controls.style.height = `calc(${lanes} * var(--marker-size))`;
  }
  new ResizeObserver(arrange).observe(controls);
  return { panel, update, clear };
}
