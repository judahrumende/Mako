import { initializeSidebar } from "./workspace-sidebar.js";
import "./workspace-notices.js";
import { notificationBell } from "./workspace-notification-centre.js";

const $ = id => document.getElementById(id);
const menu = $("ws-menu");
const rail = $("ws-rail");
const sidebar = $("ws-sidebar");
const slot = $("ws-sidebar-slot");
const drawer = $("ws-drawer");
const expand = $("ws-expand");
const collapse = $("ws-collapse");
const tooltip = $("ws-rail-tooltip");
const desktop = matchMedia("(width > 650px)");
const wide = matchMedia("(min-width: 68.75em)");
const chief = document.body.classList.contains("ws-chief");
const preferenceKey = chief ? "archipelago.chief.sidebar.expanded.v1" : "archipelago.sidebar.expanded.v1";

document.addEventListener("keydown", () => document.body.removeAttribute("data-panel-motion"), true);
document.addEventListener("pointerdown", event => {
  document.body.toggleAttribute("data-panel-motion", true);
  const panel = event.target.closest("dialog[data-edge]:modal");
  if (!panel || !event.isPrimary || event.button !== 0 || event.pointerType === "mouse") return;
  if (event.target.closest("button,a,input,select,textarea,summary,[contenteditable=true],pre")) return;
  const bounds = panel.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;

  const direction = panel.dataset.edge === "left" ? -1 : 1;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let startOffset;
  let distance = 0;
  let sample = event;
  let previous = event;

  function move(next) {
    if (next.pointerId !== event.pointerId) return;
    const dx = next.clientX - event.clientX;
    if (startOffset === undefined) {
      const dy = next.clientY - event.clientY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      if (Math.abs(dy) >= Math.abs(dx)) return listeners.abort();
      const transform = getComputedStyle(panel).transform;
      startOffset = transform === "none" ? 0 : direction * new DOMMatrix(transform).m41;
      panel.setPointerCapture(event.pointerId);
      panel.setAttribute("data-swiping", "");
    }
    if (next.timeStamp - sample.timeStamp > 80) sample = previous;
    previous = next;
    distance = Math.min(bounds.width, startOffset + direction * dx);
    const offset = distance < 0 ? distance * .15 : distance;
    panel.style.transform = `translateX(${direction * offset}px)`;
    panel.style.setProperty("--swipe-scrim", String(1 - Math.max(0, distance) / bounds.width));
  }

  function finish(end) {
    if (end.pointerId !== undefined && end.pointerId !== event.pointerId) return;
    listeners.abort();
    if (startOffset === undefined) return;
    const velocity = end.timeStamp - previous.timeStamp > 80 ? 0
      : direction * (previous.clientX - sample.clientX) / Math.max(1, end.timeStamp - sample.timeStamp);
    const dismiss = end.type === "pointerup" && (velocity > .5 || (velocity > -.5 && distance > bounds.width * .4));
    panel.removeAttribute("data-swiping");
    panel.style.removeProperty("transform");
    panel.style.removeProperty("--swipe-scrim");
    if (dismiss) {
      panel.setAttribute("data-swiped", "");
      panel.close();
    }
  }

  document.addEventListener("pointermove", move, options);
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, finish, options);
  panel.addEventListener("lostpointercapture", lost => {
    if (lost.target === panel) finish(lost);
  }, options);
  panel.addEventListener("close", finish, options);
}, true);

if (document.body.classList.contains("ws-guided") && window.visualViewport) {
  const viewport = window.visualViewport;
  const fitFooter = () => document.body.classList.toggle("ws-guided-keyboard",
    viewport.scale === 1 && document.documentElement.clientHeight - viewport.height > 110);
  viewport.addEventListener("resize", fitFooter);
  fitFooter();
}

if (menu && sidebar) {
  drawer.dataset.edge = "left";
  const toolbar = menu.closest(".ws-toolbar");
  const chiefHeader = chief && document.querySelector(".chief-header");
  if (chiefHeader) {
    chiefHeader.querySelector(".chief-nav-actions").prepend(toolbar);
    const mode = toolbar.querySelector(".ws-mode-label");
    if (mode) chiefHeader.querySelector(".chief-mode").append(mode);
  }
  const { refresh } = initializeSidebar(sidebar);
  const bell = notificationBell();
  const readPreference = () => {
    try { return localStorage.getItem(preferenceKey) === "true"; } catch { return false; }
  };
  let expanded = readPreference();
  let drawerTrigger;
  let drawerScroll;

  function dock(open, focus = false) {
    if (wide.matches && drawer.contains(sidebar)) slot.append(sidebar);
    if (!desktop.matches) menu.after(bell);
    else if (open) collapse.before(bell);
    else $("ws-rail-search").before(bell);
    sidebar.hidden = !open && !drawer.contains(sidebar);
    document.body.classList.toggle("ws-sidebar-docked", open);
    expand.hidden = open;
    $("ws-rail-search").hidden = open;
    expand.setAttribute("aria-expanded", String(open));
    if (open) {
      if (focus) collapse.focus({ preventScroll: true });
      void refresh();
    } else if (focus) {
      expand.focus({ preventScroll: true });
    }
  }

  function openDrawer(trigger) {
    drawer.removeAttribute("data-swiped");
    drawerTrigger = trigger;
    drawerScroll = { left: document.body.scrollLeft, top: document.body.scrollTop, behavior: "instant" };
    if (!drawer.contains(sidebar)) drawer.append(sidebar);
    sidebar.hidden = false;
    collapse.setAttribute("aria-label", "Close navigation");
    collapse.title = "Close navigation";
    drawer.showModal();
    trigger.setAttribute("aria-expanded", "true");
    const current = desktop.matches ? collapse : sidebar.querySelector(".ws-mobile-destinations [aria-current]");
    (current ?? collapse).focus({ preventScroll: true });
    void refresh();
  }

  function restoreDrawer() {
    if (drawer.open || !drawerTrigger) return;
    const trigger = drawerTrigger;
    drawerTrigger = undefined;
    trigger?.setAttribute("aria-expanded", "false");
    collapse.setAttribute("aria-label", "Collapse sidebar");
    collapse.title = "Collapse sidebar";
    dock(wide.matches && expanded);
    (trigger?.getClientRects().length ? trigger : desktop.matches ? (expand.hidden ? collapse : expand) : menu)
      .focus({ preventScroll: true });
    if (drawerScroll) document.body.scrollTo(drawerScroll);
    drawerScroll = undefined;
  }

  function remember(value) {
    expanded = value;
    try { localStorage.setItem(preferenceKey, String(value)); } catch {}
  }

  function syncLayout() {
    const active = document.activeElement;
    const focusInPanel = sidebar.contains(active);
    const focusInRail = rail.contains(active);
    if (drawer.open) {
      drawer.close();
      restoreDrawer();
    } else {
      dock(wide.matches && expanded);
      if (!desktop.matches && (focusInPanel || focusInRail)) menu.focus({ preventScroll: true });
      else if (focusInPanel && !expand.hidden && desktop.matches) expand.focus({ preventScroll: true });
      else if (expanded && wide.matches && focusInRail) {
        const href = active.getAttribute("href");
        const matching = [...sidebar.querySelectorAll(".ws-navigation a")].find(item => item.getAttribute("href") === href);
        (matching ?? collapse).focus({ preventScroll: true });
      } else if (desktop.matches && active === menu) (expand.hidden ? collapse : expand).focus({ preventScroll: true });
    }
  }

  menu.addEventListener("click", () => openDrawer(menu));
  expand.addEventListener("click", () => {
    if (wide.matches) {
      remember(true);
      dock(true, true);
    } else openDrawer(expand);
  });
  collapse.addEventListener("click", () => {
    if (drawer.open) drawer.close();
    else {
      remember(false);
      dock(false, true);
    }
  });
  drawer.addEventListener("close", restoreDrawer);
  drawer.addEventListener("click", event => {
    if (event.target !== drawer) return;
    const rect = drawer.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) drawer.close();
  });
  desktop.addEventListener("change", syncLayout);
  wide.addEventListener("change", syncLayout);
  window.addEventListener("storage", event => {
    if (event.key === preferenceKey) {
      expanded = event.newValue === "true";
      if (wide.matches) syncLayout();
    }
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    if ($("ws-search").open) $("ws-search").close();
    expanded = readPreference();
    syncLayout();
    void refresh(true);
  });
  if (!chiefHeader) {
    const measure = () => document.documentElement.style.setProperty("--ws-toolbar-height", `${toolbar.offsetHeight}px`);
    new ResizeObserver(() => requestAnimationFrame(measure)).observe(toolbar);
    measure();
  }

  let tooltipTimer;
  let lastTooltip = -Infinity;
  function hideTooltip() {
    clearTimeout(tooltipTimer);
    if (!tooltip.hidden) lastTooltip = performance.now();
    tooltip.hidden = true;
  }
  function positionTooltip(control, instant = false) {
    if (!control.getClientRects().length) return;
    tooltip.toggleAttribute("data-instant", instant);
    const rect = control.getBoundingClientRect();
    tooltip.textContent = control.dataset.label;
    tooltip.style.left = `${rect.right + 8}px`;
    tooltip.hidden = false;
    const half = tooltip.offsetHeight / 2;
    tooltip.style.top = `${Math.max(half, Math.min(innerHeight - half, rect.top + rect.height / 2))}px`;
  }
  rail.addEventListener("pointerover", event => {
    if (event.pointerType === "touch" || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const control = event.target.closest("[data-label]");
    if (!control || control.contains(event.relatedTarget)) return;
    hideTooltip();
    if (performance.now() - lastTooltip < 300) positionTooltip(control, true);
    else tooltipTimer = setTimeout(() => positionTooltip(control), 500);
  });
  rail.addEventListener("pointerout", event => {
    const control = event.target.closest("[data-label]");
    if (control && !control.contains(event.relatedTarget)) hideTooltip();
  });
  rail.addEventListener("focusin", event => {
    const control = event.target.closest("[data-label]");
    if (control?.matches(":focus-visible")) { hideTooltip(); positionTooltip(control, true); }
  });
  for (const type of ["pointerleave", "focusout", "click", "scroll"]) {
    rail.addEventListener(type, hideTooltip);
  }
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") hideTooltip();
  });
  window.addEventListener("resize", hideTooltip);
  syncLayout();
  if (desktop.matches && sidebar.hidden) void refresh();
}
