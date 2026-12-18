// DOM components for the workspace shell. All strings are text, including provider output.
import { el, metricText } from "./workspace-dom.js";

export const row = (...children) => el("div", "ar-row", ...children);
export const stack = (...children) => el("div", "ar-stack", ...children);
export const card = (...children) =>
  el("section", "ar-card ar-stack", ...children);
export const label = (text) => el("strong", "ar-label", text);
export const meta = (text) => el("span", "ar-meta", text);
export const grow = (...children) => el("div", "ar-grow", ...children);
export const icon = (name) => {
  const glyph = el("i", "ph ph-" + name);
  glyph.setAttribute("aria-hidden", "true");
  return glyph;
};
export function action(text, run, variant = "secondary", glyph) {
  const node = el("button", "ar-action", glyph ? icon(glyph) : null, text);
  node.type = "button";
  node.dataset.variant = variant;
  node.disabled = !run;
  if (run) node.addEventListener("click", run);
  return node;
}
export function iconButton(name, text, run) {
  const node = action("", run, "quiet", name);
  node.title = text;
  node.setAttribute("aria-label", text);
  return node;
}
const glyphs = {
  working: "wave-sine",
  success: "check-circle",
  failed: "x-circle",
  attention: "warning",
  waiting: "clock",
  neutral: "info",
};
export function status(text, tone = "neutral") {
  const node = el("span", "ar-status", icon(glyphs[tone] || "info"), text);
  node.dataset.tone = tone;
  return node;
}
export function segments(name, choices, value, change) {
  const group = el("div", "ar-segments");
  group.role = "group";
  group.setAttribute("aria-label", name);
  for (const choice of choices) {
    const item = action(
      choice,
      () => {
        for (const child of group.children)
          child.setAttribute("aria-pressed", String(child === item));
        change(choice);
      },
      "quiet",
    );
    item.setAttribute("aria-pressed", String(choice === value));
    group.append(item);
  }
  return group;
}
export function field(
  name,
  {
    value = "",
    placeholder = "",
    hint = "",
    error = "",
    options,
    type = "text",
  } = {},
) {
  const control = el(
    options ? "select" : type === "textarea" ? "textarea" : "input",
    "ar-input",
  );
  if (options)
    for (const option of options) control.append(new Option(option, option));
  else if (type !== "textarea") control.type = type;
  if (!options || options.includes(value)) control.value = value;
  control.placeholder = placeholder;
  const wrapper = el("label", "ar-field", label(name), control);
  if (error || hint) {
    const note = meta(error || hint);
    note.id = "hint-" + crypto.randomUUID();
    control.setAttribute("aria-describedby", note.id);
    if (error) control.setAttribute("aria-invalid", "true");
    wrapper.append(note);
  }
  return wrapper;
}
export function toggle(name, checked, change, kind = "checkbox") {
  const input = el("input", "ar-toggle");
  input.type = "checkbox";
  if (kind === "switch") input.role = "switch";
  input.checked = checked;
  input.disabled = !change;
  if (change) input.onchange = () => change(input.checked);
  return el("label", "ar-row ar-choice", grow(name), input);
}
export function agent(name, role, art) {
  const face = el("span", "avatar-art ar-face");
  face.dataset.art = art;
  return row(face, grow(label(name), meta(role)));
}
export function roster(people, selection, change) {
  const selected = new Set(selection);
  return stack(
    ...people.map(({ id, name, role, art }) =>
      toggle(agent(name, role, art), selected.has(id), (on) => {
        if (on) selected.add(id);
        else selected.delete(id);
        change([...selected]);
      }),
    ),
  );
}
export function expandable(title, ...body) {
  const trigger = el("button", "ws-disclose", title, icon("caret-down"));
  trigger.type = "button";
  const panel = el("ui-collapsible-panel", "", stack(...body));
  panel.hidden = true;
  return el("ui-collapsible", "ws-expandable", el("ui-collapsible-trigger", "", trigger), panel);
}

export function searchField(label, value, placeholder) {
  const input = el("input", "ar-input");
  input.type = "search";
  input.defaultValue = value;
  input.placeholder = placeholder;
  const clear = el("button", "ws-clear-search", icon("x"));
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear " + label.toLowerCase());
  return el("ui-field", "ar-field", el("ui-field-label", "ar-label", label),
    el("ui-input-group", "ws-search-field", el("ui-input", "", input), el("ui-input-clear", "", clear)));
}

export function disclosure(title, ...body) {
  return el("details", "ar-details", el("summary", "", title), stack(...body));
}
export function timeline(steps) {
  return el(
    "ol",
    "ar-flow",
    ...steps.map(([title, state, detail]) => {
      const item = el(
        "li",
        "",
        icon(glyphs[state] || "clock"),
        grow(label(title), detail ? meta(detail) : null),
      );
      item.dataset.tone = state;
      return item;
    }),
  );
}
export function metric(amount, unit, note) {
  return stack(row(el("span", "ar-number", amount instanceof Node ? amount : metricText(amount)), meta(unit)), note);
}
export function table(head, rows, caption, { rowHeaders = false } = {}) {
  const tr = (tag, cells) =>
    el("tr", "", ...cells.map((cell, index) => {
      const scope = tag === "th" ? "col" : rowHeaders && index === 0 ? "row" : null;
      const node = el(scope ? "th" : "td", "", cell);
      if (scope) node.scope = scope;
      return node;
    }));
  const scroller = el(
    "div",
    "ar-scroll",
    el(
      "table",
      "ar-table",
      el("caption", "", caption),
      el("thead", "", tr("th", head)),
      el("tbody", "", ...rows.map((r) => tr("td", r))),
    ),
  );
  scroller.tabIndex = 0;
  return scroller;
}
function validate(values) {
  if (!values.every((n) => Number.isFinite(n) && n >= 0))
    throw new RangeError("Expected finite non-negative observations");
}
function part(index, width, height) {
  const block = el("span", "ar-part");
  block.style.backgroundColor = "var(--ar-series-" + (index % 5) + ")";
  block.style.width = width;
  block.style.height = height;
  block.setAttribute("aria-hidden", "true");
  return block;
}
const legend = (names) =>
  row(...names.map((name, i) => row(part(i, ".55rem", ".55rem"), meta(name))));
export function allocation(limit, items, unit, format = value => value.toLocaleString("en-US")) {
  if (items.length > 5) throw new RangeError("At most five categories");
  const values = items.map(([, value]) => value);
  validate([limit, ...values]);
  const total = values.reduce((a, b) => a + b, 0);
  const denominator = Math.max(limit, total, 1);
  return stack(
    metric(
      format(total),
      "of " + format(limit) + " " + unit,
    ),
    el(
      "div",
      "ar-track",
      ...values.map((v, i) => part(i, (100 * v) / denominator + "%", "100%")),
    ),
    legend(
      items.map(([name, value]) => name + " " + format(value)),
    ),
    total > limit ? status("Over limit", "failed") : null,
  );
}
// One row per time bucket, label first. Missing observations must stay outside the series.
export function chart(series, rows) {
  if (!series.length || series.length > 5)
    throw new RangeError("Use one to five series");
  if (!rows.length) return meta("No observations");
  const totals = rows.map(([, ...values]) => {
    if (values.length !== series.length)
      throw new RangeError("Incomplete observation");
    validate(values);
    return values.reduce((a, b) => a + b, 0);
  });
  const peak = totals.reduce((a, b) => Math.max(a, b), 0) || 1;
  const plot = el(
    "div",
    "ar-plot",
    ...rows.map(([date, ...values]) => {
      const bar = el(
        "div",
        "ar-bar",
        ...values.map((v, i) => part(i, "100%", (100 * v) / peak + "%")),
      );
      bar.title =
        date + " · " + values.map((v, i) => series[i] + " " + v).join(" · ");
      return bar;
    }),
  );
  return stack(
    plot,
    row(grow(meta(rows[0][0])), meta(rows.at(-1)[0])),
    legend(series),
    disclosure(
      "View values",
      table(["Period", ...series], rows, "Activity by period"),
    ),
  );
}
export function message(text, owner = false) {
  return el("div", owner ? "ar-owner" : "ar-answer", text);
}
export function composer(placeholder, submit, draft = "") {
  const input = el("textarea", "ar-draft");
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  input.value = draft;
  const send = action(
    "Send",
    () => {
      if (input.value.trim()) submit(input.value);
    },
    "primary",
    "arrow-up",
  );
  input.oninput = () => (send.disabled = !input.value.trim());
  input.oninput();
  return el("div", "ar-composer", input, row(grow(meta("Text reply")), send));
}
export function notice(title, body, tone, control) {
  const node = card(row(grow(status(title, tone)), control), meta(body));
  node.role = "status";
  return node;
}
export function dialog(title, ...children) {
  const modal = el("dialog", "ar-modal");
  modal.setAttribute("aria-label", title);
  modal.append(
    card(
      row(
        grow(label(title)),
        iconButton("x", "Close", () => modal.close()),
      ),
      ...children,
    ),
  );
  modal.onclose = async () => {
    await Promise.allSettled(modal.getAnimations().map(animation => animation.finished));
    if (!modal.open) modal.remove();
  };
  document.body.append(modal);
  modal.showModal();
  return modal;
}
export function progress(name, value, max) {
  validate([value, max]);
  if (!max || value > max) throw new RangeError("Invalid progress");
  const bar = el("progress", "ar-progress");
  bar.max = max;
  bar.value = value;
  return el(
    "label",
    "ar-field",
    row(grow(label(name)), meta(value + " / " + max)),
    bar,
  );
}

export function navigation(name, links, current) {
  const nav = el("nav", "ar-nav");
  nav.setAttribute("aria-label", name);
  for (const [text, href, glyph] of links) {
    if (!/^\/[a-z0-9]/i.test(href) || href.includes("\\"))
      throw new TypeError("Use a workspace path");
    const link = el("a", "ar-link", icon(glyph), text);
    link.href = href;
    if (href === current) link.setAttribute("aria-current", "page");
    nav.append(link);
  }
  return nav;
}
export function breadcrumb(name, trail) {
  const nav = el("nav", "ar-row");
  nav.setAttribute("aria-label", name);
  trail.forEach((text, index) => {
    if (index) nav.append(icon("caret-right"));
    nav.append(index === trail.length - 1 ? label(text) : meta(text));
  });
  return nav;
}
export function notification(title, body, tone, close) {
  const node = notice(
    title,
    body,
    tone,
    iconButton("x", "Dismiss", () => {
      node.remove();
      close?.();
    }),
  );
  return node;
}
export function popover(name, ...items) {
  const panel = el("div", "ar-popover", ...items);
  panel.popover = "auto";
  const trigger = el("button", "ar-action", icon("caret-down"), name);
  trigger.type = "button";
  trigger.popoverTargetElement = panel;
  panel.addEventListener("beforetoggle", (event) => {
    if (event.newState === "open") {
      const rect = trigger.getBoundingClientRect();
      panel.style.left =
        Math.max(8, Math.min(innerWidth - 248, rect.left)) + "px";
      panel.style.top = Math.min(innerHeight / 2, rect.bottom + 6) + "px";
    }
  });
  panel.addEventListener("click", (event) => {
    if (event.target.closest("button")) panel.hidePopover();
  });
  return row(trigger, panel);
}

// Owner checkout only. Moving the card opens review without authorizing a charge.
export function paymentReader({ description, amount, environment, accept }) {
  const screen = el(
    "div",
    "ar-reader-display",
    meta(environment),
    label(description),
    el("strong", "ar-total", amount),
  );
  const hint = meta("Tap the card or drag it onto the reader");
  const tap = el("button", "ar-bank-card");
  tap.type = "button";
  tap.setAttribute(
    "aria-label",
    "Tap or drag card to review",
  );
  const symbol = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  symbol.setAttribute("viewBox", "0 0 21 24");
  symbol.setAttribute("aria-hidden", "true");
  // ContactlessSymbol paths from the supplied ContactlessPayment example.
  for (const d of [
    "M5.45 9.11a4.5 4.5 0 0 1 0 5.78",
    "M8.51 6.54a8.5 8.5 0 0 1 0 10.92",
    "M11.58 3.97a12.5 12.5 0 0 1 0 16.07",
    "M14.64 1.39a16.5 16.5 0 0 1 0 21.21",
  ]) {
    const path = document.createElementNS(symbol.namespaceURI, "path");
    path.setAttribute("d", d);
    symbol.append(path);
  }
  tap.append(
    row(grow("Mako"), symbol),
    el("span", "ar-chip"),
    "Virtual card",
  );
  screen.prepend(symbol.cloneNode(true));
  const node = el("div", "ar-reader ar-stack", screen, tap, hint);
  function review() {
    const back = action("Back", () => {
      node.replaceChildren(screen, tap, hint);
      tap.focus({ preventScroll: true });
    });
    const title = label("Review payment");
    title.tabIndex = -1;
    node.replaceChildren(
      title,
      el(
        "div",
        "ar-reader-display",
        meta(environment),
        label(description),
        el("strong", "ar-total", amount),
      ),
      accept,
      back,
    );
    // Keep focus off Accept so a held activation key cannot submit.
    title.focus({ preventScroll: true });
  }
  tap.onclick = (event) => {
    if (event.detail === 0 && !drag) review();
  };
  let drag;
  tap.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    tap.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    node.dataset.dragging = "true";
  };
  function overReader(event) {
    const rect = screen.getBoundingClientRect();
    return (
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    );
  }
  tap.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 8) drag.moved = true;
    tap.style.transform =
      "translate(" +
      (event.clientX - drag.x) +
      "px," +
      (event.clientY - drag.y) +
      "px) rotate(-4deg)";
    const over = overReader(event);
    node.dataset.over = String(over);
    hint.textContent = over
      ? "Release to review"
      : "Tap the card or drag it onto the reader";
  };
  function finish(event) {
    if (event.pointerId !== drag?.id) return;
    const tapped = !drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 8;
    const landed = event.type === "pointerup" && (tapped || overReader(event));
    drag = undefined;
    delete node.dataset.dragging;
    delete node.dataset.over;
    tap.style.transform = "";
    hint.textContent = "Tap the card or drag it onto the reader";
    if (landed) review();
  }
  tap.onpointercancel = tap.onlostpointercapture = tap.onpointerup = finish;
  return node;
}

export function receiptPrinter({
  environment,
  description,
  amount,
  reference,
  transaction,
  checked,
  settlement,
}) {
  const title = el("div", "ar-printer-state", "Printing receipt");
  title.role = "status";
  const paper = el(
    "div",
    "ar-paper",
    label("Mako"),
    environment,
    el("hr"),
    description,
    row(grow("Total"), label(amount)),
    el("hr"),
    reference,
    transaction,
    checked,
    settlement,
  );
  const node = el(
    "div",
    "ar-printer",
    el("div", "ar-machine", title),
    el("div", "ar-feed", paper),
  );
  const complete = () => (title.textContent = "Receipt ready");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) complete();
  else paper.addEventListener("animationend", complete, { once: true });
  return node;
}
