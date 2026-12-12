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
const desktop = matchMedia("(min-width: 48em)");
const wide = matchMedia("(min-width: 68.75em)");
const chief = document.body.classList.contains("ws-chief");
const preferenceKey = chief ? "archipelago.chief.sidebar.expanded.v1" : "archipelago.sidebar.expanded.v1";

if (document.body.classList.contains("ws-guided") && window.visualViewport) {
  const viewport = window.visualViewport;
  const fitFooter = () => document.body.classList.toggle("ws-guided-keyboard",
    viewport.scale === 1 && document.documentElement.clientHeight - viewport.height > 110);
  viewport.addEventListener("resize", fitFooter);
  fitFooter();
}

if (menu && sidebar) {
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
    try { return localStorage.getItem(preferenceKey) !== "false"; } catch { return true; }
  };
  let expanded = readPreference();
  let drawerTrigger;
  let drawerScroll;

  function dock(open, focus = false) {
    if (!desktop.matches) menu.after(bell);
    else if (open) collapse.before(bell);
    else $("ws-rail-search").before(bell);
    sidebar.hidden = !open;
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
    drawerTrigger = trigger;
    drawerScroll = { left: scrollX, top: scrollY, behavior: "instant" };
    drawer.append(sidebar);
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
    if (drawer.open || !drawer.contains(sidebar)) return;
    slot.append(sidebar);
    const trigger = drawerTrigger;
    drawerTrigger = undefined;
    trigger?.setAttribute("aria-expanded", "false");
    collapse.setAttribute("aria-label", "Collapse sidebar");
    collapse.title = "Collapse sidebar";
    dock(wide.matches && expanded);
    (trigger?.getClientRects().length ? trigger : desktop.matches ? (expand.hidden ? collapse : expand) : menu)
      .focus({ preventScroll: true });
    if (drawerScroll) window.scrollTo(drawerScroll);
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
      else if (focusInPanel && sidebar.hidden && desktop.matches) expand.focus({ preventScroll: true });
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
    if (event.target === drawer) drawer.close();
  });
  desktop.addEventListener("change", syncLayout);
  wide.addEventListener("change", syncLayout);
  window.addEventListener("storage", event => {
    if (event.key === preferenceKey) {
      expanded = event.newValue !== "false";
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
    new ResizeObserver(measure).observe(toolbar);
    measure();
  }

  let tooltipTimer;
  let lastTooltip = -Infinity;
  function hideTooltip() {
    clearTimeout(tooltipTimer);
    if (!tooltip.hidden) lastTooltip = performance.now();
    tooltip.hidden = true;
  }
  function positionTooltip(control) {
    const rect = control.getBoundingClientRect();
    tooltip.textContent = control.dataset.label;
    tooltip.style.left = `${rect.right + 8}px`;
    tooltip.hidden = false;
    const half = tooltip.offsetHeight / 2;
    tooltip.style.top = `${Math.max(half, Math.min(innerHeight - half, rect.top + rect.height / 2))}px`;
  }
  rail.addEventListener("pointerover", event => {
    if (event.pointerType === "touch") return;
    const control = event.target.closest("[data-label]");
    if (!control || control.contains(event.relatedTarget)) return;
    hideTooltip();
    tooltipTimer = setTimeout(() => positionTooltip(control), performance.now() - lastTooltip < 300 ? 0 : 500);
  });
  rail.addEventListener("pointerout", event => {
    const control = event.target.closest("[data-label]");
    if (control && !control.contains(event.relatedTarget)) hideTooltip();
  });
  rail.addEventListener("focusin", event => {
    const control = event.target.closest("[data-label]");
    if (control) { hideTooltip(); positionTooltip(control); }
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
