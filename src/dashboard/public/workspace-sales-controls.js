import { el, get, primary, link } from "./workspace-ui.js";
import { action as button, field as inputField } from "./workspace-library.js";
export const $ = id => document.getElementById(id);
export const post = body => get("/api/sales", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  signal: AbortSignal.timeout(120000),
});
let busy = false;
let callbacks;
export function configureSalesControls(value) { callbacks = value; }
export function field(label, name, options = {}) {
  if (options.type === "checkbox") return el("label", "payment-check",
    Object.assign(el("input"), { type: "checkbox", name, required: options.required !== false, checked: options.checked ?? false,
      value: options.value ?? "", autocomplete: "off" }), label);
  const wrapper = inputField(label, { type: options.multiline ? "textarea" : options.type, value: options.value ?? "" });
  const control = wrapper.querySelector("input, textarea");
  control.name = name;
  control.required = options.required !== false;
  control.autocomplete = "off";
  if (options.max) control.maxLength = options.max;
  if (options.type === "datetime-local") control.step = "any";
  if (options.type === "file") control.accept = ".csv,text/csv";
  return wrapper;
}

export function form(label, children, action, refresh) {
  const node = el("form", "ws-stack-small", ...children);
  const submit = el("button", primary, label);
  submit.type = "submit";
  node.append(submit);
  node.addEventListener("submit", event => {
    event.preventDefault();
    const values = new FormData(node);
    void perform(submit, () => action(values), refresh && (control => refresh(control, values)));
  });
  return node;
}

export function fieldGroup(title, ...children) {
  return el("fieldset", "sales-field-group ws-stack-small", el("legend", "", title), ...children);
}

export async function perform(control, action, refresh) {
  if (busy) return;
  busy = true;
  if (refresh) {
    control.focus({ preventScroll: true });
    control.setAttribute("aria-disabled", "true");
  } else control.disabled = true;
  $("sales-status").textContent = "Working…";
  try {
    const result = await action();
    if (refresh) await refresh(control, result);
    else await callbacks.load();
    $("sales-status").textContent = "Saved.";
  } catch (error) {
    if (error.message.startsWith("A newer buyer reply arrived.")) await callbacks.load();
    $("sales-status").textContent = error.message;
    const revision = { ...callbacks.connectorRevision };
    await get("/api/connectors").then(connections => callbacks.updateSharedConnections(connections, revision)).catch(() => {});
  } finally {
    if (refresh) control.removeAttribute("aria-disabled");
    else control.disabled = false;
    busy = false;
  }
}

export function action(label, payload, style = "quiet") {
  return button(label, event => perform(event.currentTarget, () => post(payload)), style);
}

export function external(label, url) {
  const anchor = link(label, url);
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

export function reveal(label, target) {
  return button(label, () => {
    const node = $(target);
    if (!node) return;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === "DETAILS") ancestor.open = true;
    }
    const focus = node.querySelector("summary, h2, h3") ?? node;
    if (focus.tagName !== "SUMMARY") focus.tabIndex = -1;
    focus.focus();
    focus.scrollIntoView({ block: "nearest" });
  }, "primary");
}

