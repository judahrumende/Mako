import "@ui-sdk/web/button";
import "@ui-sdk/web/collapsible";
import "@ui-sdk/web/field";
import "@ui-sdk/web/input";
import "@ui-sdk/web/segmented-control";
import {
  bindViewport, createTypeahead, inputHints, isComposing, isRTL,
  isTypeaheadKey, labelOf, spatialMove,
} from "@ui-sdk/core";
import "./workspace-interactions.css";

const move = spatialMove();
const find = createTypeahead();
const groups = "nav, .ar-segments, .ws-panel-section, .agents-tree-rows, .ws-actions, .ws-guide-controls, .ws-help-list, .ws-profile-card, .ws-panel-controls";
let previous: Element | null = null;

document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
      isComposing(event) || !(event.target instanceof HTMLElement)) return;
  const control = event.target.closest<HTMLElement>("a[href],button");
  const group = control?.closest(groups);
  if (!group || !control || control.closest('[role="tablist"],[role="radiogroup"],[role="menu"],[role="listbox"],[contenteditable]')) return;
  if (previous !== group) find.reset();
  previous = group;
  const typing = isTypeaheadKey(event) && (event.key !== " " || find.active());
  if (!typing && !["Home","End","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) return;
  const items = Array.from(group.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)'))
    .filter(el => el.closest(groups) === group && !el.closest("[inert]") && el.getClientRects().length)
    .map((el, i) => ({ key: String(i), el, props: {} }));
  const from = items.find(item => item.el === control);
  if (!from) return;
  const key = typing
    ? find(event.key, items.map(({ el }) => labelOf(el) || el.getAttribute("aria-label") || ""), Number(from.key))
    : move(event, { from, items, rtl: isRTL(control) });
  const next = items[Number(key)];
  if (next) {
    event.preventDefault();
    next.el.focus();
  }
});

document.addEventListener("focusin", event => {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  const kind = field.closest(".mp-composer") ? "message" :
    field.type === "number" ? (field.getAttribute("step") === "1" ? "numeric" : "decimal") :
    field.type === "search" || field.type === "url" || field.type === "email" || field.type === "tel" ? field.type : null;
  if (!kind) return;
  for (const [name, value] of Object.entries(inputHints(kind))) {
    if (name !== "autoComplete" && !field.hasAttribute(name)) field.setAttribute(name, value);
  }
}, true);

bindViewport(document.documentElement, {
  onChange({keyboardInset, keyboard}) {
    if (document.body.classList.contains("ws-guided")) {
      document.body.classList.toggle("ws-guided-keyboard", Math.max(keyboardInset, keyboard) > 110);
    }
  }
});
