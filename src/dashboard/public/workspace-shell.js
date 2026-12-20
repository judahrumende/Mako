import { mountAppearance } from "./workspace-command.js";
import { action, dialog, field } from "./workspace-library.js";
import { button, el, get, workspaceIcon } from "./workspace-ui.js";
import { initializeSidebar } from "./workspace-sidebar.js";
import "./workspace-notices.js";
import { notificationBell } from "./workspace-notification-centre.js";

const $ = id => document.getElementById(id);
const business = document.querySelector('meta[name="archipelago-business"]')?.content;
if (business) {
  const brand = document.querySelector(".ws-brand");
  if (brand) brand.lastChild.textContent = business;
}
const menu = $("ws-menu");
const rail = $("ws-rail");
const sidebar = $("ws-sidebar");
// Older running dashboard processes still serve the retired Work link.
for (const link of document.querySelectorAll(':is(#ws-sidebar, #ws-rail) a[href="/work"]')) link.remove();
const slot = $("ws-sidebar-slot");
const drawer = $("ws-drawer");
const expand = $("ws-expand");
const collapse = $("ws-collapse");
const tooltip = $("ws-rail-tooltip");
const desktop = matchMedia("(width > 650px)");
const wide = matchMedia("(min-width: 68.75em)");
const chief = document.body.classList.contains("ws-chief");
const preferenceKey = () => document.body.classList.contains("ws-chief") ? "archipelago.chief.sidebar.expanded.v1" : "archipelago.sidebar.expanded.v1";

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

function mountLocalProfile(appearance) {
  const key = "archipelago.localProfile.displayName";
  const avatar = el("span", "ws-profile-avatar");
  avatar.setAttribute("aria-hidden", "true");
  const name = el("strong");
  const identity = button(avatar, editProfile, "ws-profile-identity");
  identity.setAttribute("aria-haspopup", "dialog");
  identity.append(el("span", "ws-profile-copy", name), workspaceIcon("profile-toggle"));
  const footer = el("footer", "ws-profile-card", identity);
  const navigation = sidebar.querySelector(".ws-navigation");
  const settings = navigation.querySelector('a[href="/settings"]');
  settings.title = "Settings";
  settings.querySelector("span").classList.add("visually-hidden");
  footer.append(settings, appearance);
  sidebar.append(footer);

  let value;
  function updateProfile() {
    try { value = localStorage.getItem(key)?.trim(); } catch {}
    name.textContent = value || "Workspace owner";
    identity.setAttribute("aria-label", "Edit profile, " + name.textContent);
    avatar.textContent = value ? value.split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase() : "";
    if (!value) avatar.append(workspaceIcon("local-owner"));
  }

  function editProfile() {
    const display = field("Display name", {
      value: value || "",
      placeholder: "Workspace owner",
      hint: "Saved in this browser only.",
    });
    const input = display.querySelector("input");
    input.maxLength = 48;
    input.autocomplete = "nickname";
    const error = el("span", "ar-meta");
    error.setAttribute("role", "alert");
    const save = action("Save", () => form.requestSubmit(), "primary");
    const form = el("form", "ar-stack", display, error, save);
    const modal = dialog("Local profile", form);
    modal.classList.add("ws-profile-editor");
    modal.querySelector('[aria-label="Close"]').replaceChildren(workspaceIcon("close"));
    form.onsubmit = event => {
      event.preventDefault();
      const value = input.value.trim();
      try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
      } catch {
        error.textContent = "Allow local storage to save your name.";
        return;
      }
      updateProfile();
      modal.close();
    };
    input.focus();
  }

  updateProfile();
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) updateProfile();
  });
}

if (menu && sidebar) {
  drawer.dataset.edge = "left";
  const toolbar = menu.closest(".ws-toolbar");
  let liveClock=false;
  async function showClock(data){
    if(liveClock || location.pathname==="/portfolio")return;
    try{
      const state=data??await get("/api/commercial-operation/clock");
      if(state.launch && !liveClock){
        liveClock=true;
        document.querySelector("[data-lab-clock]")?.remove();
        (await import("./portfolio-clock.js")).mountClock(toolbar,true);
      }else if(!state.launch && localPreviewEnabled() && !document.querySelector("[data-lab-clock]")){
        (await import("./portfolio-clock.js")).mountClock(toolbar);
      }
    }catch{}
  }
  if(location.pathname==="/portfolio")void import("./portfolio-clock.js").then(m=>m.mountClock(toolbar));
  else void showClock();
  window.addEventListener("commercial-update",event=>showClock(event.detail));
  function localPreviewEnabled() {
    try { return localStorage.getItem("archipelago.portfolioLab") === "on"; }
    catch { return false; }
  }
  const chiefHeader = chief && document.querySelector(".chief-header");
  if (chiefHeader) {
    chiefHeader.querySelector(".chief-nav-actions").prepend(toolbar);
    const mode = toolbar.querySelector(".ws-mode-label");
    if (mode) document.querySelector(".chief-mode")?.append(mode);
  }
  const appearance = el("div", "ws-appearance");
  mountAppearance(appearance, theme => window.archipelagoTheme.setPreference(theme));
  mountLocalProfile(appearance);
  const { refresh } = initializeSidebar(sidebar);
  const shortcuts = sidebar.querySelector(".coast-business-links");
  if (document.body.classList.contains("ws-home") && new URLSearchParams(location.search).get("business") === "1") {
    document.querySelectorAll('.ws-navigation [data-label="Home"]').forEach(item => item.removeAttribute("aria-current"));
    sidebar.querySelector('[data-label="Businesses"]').setAttribute("aria-current", "page");
  }
  if (shortcuts && !business) {
    let previousBusinesses;
    const showBusinesses = records => {
      const signature=JSON.stringify(records.map(b=>[b.origin,b.name]));
      if(signature===previousBusinesses)return;
      previousBusinesses=signature;
      shortcuts.replaceChildren(...records.filter(b=>b.origin!==undefined).map(b=>{
        const item=document.createElement("a");
        item.href=b.origin ? b.origin+"/workspace" : "/workspace?business=1";
        item.textContent=b.name+" ↗";
        item.setAttribute("aria-label","Open "+b.name);
        return item;
      }));
    };
    document.addEventListener("workspace:businesses",event=>showBusinesses(event.detail));
    if (!document.body.classList.contains("ws-home")) {
      get("/api/businesses").then(data=>showBusinesses(data.businesses??[])).catch(()=>{});
    }
  }
  const bell = notificationBell();
  const readPreference = () => {
    try { return localStorage.getItem(preferenceKey()) !== "false"; } catch { return false; }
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
    const current = desktop.matches ? collapse : sidebar.querySelector(".ws-mobile-destinations [aria-current], .ws-profile-card [aria-current]");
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
    try { localStorage.setItem(preferenceKey(), String(value)); } catch {}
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
        const matching = [...sidebar.querySelectorAll(".ws-navigation a, .ws-profile-card a")].find(item => item.getAttribute("href") === href);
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
    if (event.key === preferenceKey()) {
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
  document.addEventListener("workspace:will-switch", () => {
    if (drawer.open) {
      drawer.close();
      restoreDrawer();
    }
    hideTooltip();
  });
  {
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

// Only primary, same-business tabs share a document. Deep links, setup,
// individual records and financial forms keep their own navigation lifecycle.
const tabs = new Map([
  ["/workspace", "Home"], ["/pay", "Pay"], ["/chief", "Chief of Staff"], ["/finance", "Finance"],
  ["/agents?view=teams", "Agents"], ["/workspace?business=1", "Businesses"],
  ["/jobs", "Jobs"], ["/inbox", "Inbox"], ["/settings", "Settings"], ["/help", "Help"],
]);
function tabKey(url) {
  const query = new URLSearchParams(url.search);
  query.delete("theme");
  const key = (url.pathname === "/" ? "/workspace" : url.pathname) + (query.size ? "?" + query : "");
  return tabs.has(key) ? key : null;
}

function mountTabs(initial) {
  // Keep React islands connected, but isolate inactive IDs, focus and styles.
  const host = el("div");
  host.hidden = host.inert = true;
  const park = host.attachShadow({mode:"closed"});
  document.body.append(host);
  let active = { key: initial, main: $("main-content"), title: document.title };
  const nonce = active.main.nonce;
  const screens = new Map([[initial, active]]);
  const preparing = new Map();
  const styles = new Map();
  let revision = 0;
  let pageLifetime = new AbortController();
  let pageHidden = false;
  const toolbar = menu.closest(".ws-toolbar");
  const mode = toolbar.querySelector(".ws-mode-label") ?? document.querySelector(".chief-mode .ws-mode-label");
  const locationLink = toolbar.querySelector(".ws-location") ?? el("a", "ws-location");
  const toolbarEnd = toolbar.querySelector(".ws-toolbar-end") ?? el("div", "ws-toolbar-end");

  function style(name) {
    const href = "/" + name + ".css";
    if (!styles.has(href)) styles.set(href, new Promise((resolve, reject) => {
      if (document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) return resolve();
      const sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = href;
      sheet.onload = resolve;
      sheet.onerror = reject;
      // Preserve the route stylesheet's position below the base layout.
      document.querySelector('link[href="/cloud.css"]').before(sheet);
    }));
    return styles.get(href);
  }

  async function prepare(key) {
    const url = new URL(key, location.origin);
    const isChief = key === "/chief";
    const pay = key === "/pay";
    const finance = key === "/finance";
    let main;
    if (isChief || finance) {
      const response = await fetch(key, { mode:"same-origin", redirect:"error", cache:"no-store", signal:pageLifetime.signal });
      if (!response.ok) throw new Error("Screen unavailable");
      const parsed = new DOMParser().parseFromString(await response.text(), "text/html");
      main = parsed.querySelector("main#main-content");
      if (!main?.querySelector(isChief ? "#chief-layout" : "#finance-tabs")) throw new Error("Unexpected screen");
      main.querySelectorAll("link, script").forEach(node => node.remove());
      main.removeAttribute("nonce");
    } else {
      const root = el("div");
      root.id = "workspace-view";
      root.setAttribute("aria-busy", "true");
      main = el("main", "ws-content", root);
      main.id = "main-content";
      main.tabIndex = -1;
    }
    main.dataset.tab = key;
    park.append(main);
    try {
      if (pay) {
        const [, module] = await Promise.all([style("workspace-pay"), import("./workspace-pay.js")]);
        main.firstElementChild.className = "pay-root";
        main.firstElementChild.removeAttribute("aria-busy");
        module.mountPay(main.firstElementChild, nonce);
      } else if (isChief) {
        const [, panels] = await Promise.all([style("workspace-chief"), import("./workspace-chief-panels.js")]);
        panels.bindChiefMain(main);
        await import("./workspace-chief.js");
      } else if (finance) {
        const [, module] = await Promise.all([style("workspace-finance"), import("./workspace-finance.js")]);
        await module.mountFinance(main, url.searchParams);
      } else {
        const css = url.pathname === "/workspace" ? style("workspace-home") :
          url.pathname === "/agents" ? style("workspace-agents") : null;
        const [, module] = await Promise.all([css, import("./workspace-pages.js")]);
        if (await module.mountWorkspaceView(main.firstElementChild, url, true) === false) {
          main.remove();
          return null;
        }
      }
      const screen = {key, main, title: (key === "/workspace?business=1" ? "Home" : tabs.get(key)) + " · Mako"};
      screens.set(key, screen);
      return screen;
    } catch (error) {
      main.remove();
      throw error;
    }
  }

  function preload(key) {
    if (screens.has(key)) return Promise.resolve(screens.get(key));
    if (!preparing.has(key)) {
      preparing.set(key, prepare(key).catch(() => null).finally(() => preparing.delete(key)));
    }
    return preparing.get(key);
  }

  const controls = [...document.querySelectorAll("#ws-sidebar a[data-label], #ws-rail a[data-label]")];
  function highlight(key) {
    for (const link of controls) {
      if (tabKey(link) === key && link.dataset.label === tabs.get(key)) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }

  function show(next, push, keyboard) {
    document.dispatchEvent(new Event("workspace:will-switch"));
    const previous = active;
    active.top = document.body.scrollTop;
    active.title = document.title;
    if (push) history.pushState({workspaceTab:next.key}, "", next.url ?? next.key);
    const chat = next.key === "/chief";
    if (chat) {
      toolbar.classList.add("ws-chief-toolbar");
      locationLink.remove();
      toolbarEnd.remove();
      next.main.querySelector(".chief-nav-actions").prepend(toolbar);
      if (mode) next.main.querySelector(".chief-mode").append(mode);
    } else {
      toolbar.classList.remove("ws-chief-toolbar");
      locationLink.href = next.key;
      locationLink.textContent = tabs.get(next.key);
      locationLink.setAttribute("aria-current", "page");
      if (business) locationLink.append(el("span", "business-context", " · " + business));
      if (mode) toolbarEnd.append(mode);
      toolbar.append(locationLink, toolbarEnd);
      if (active.main.contains(toolbar)) active.main.before(toolbar);
    }
    if (next !== active) {
      active.main.replaceWith(next.main);
      park.append(active.main);
      active = next;
    }
    document.body.classList.remove("ws-pay", "ws-home", "ws-chief", "ws-finance", "ws-agents", "ws-agents-workspace", "ws-jobs", "ws-inbox", "ws-settings", "ws-help");
    const section = next.key.split("?")[0].slice(1);
    document.body.classList.add("ws-" + (section === "workspace" ? "home" : section));
    document.title = next.title;
    highlight(next.key);
    if (next.top || previous.top) document.body.scrollTop = next.top ?? 0;
    if (keyboard) next.main.focus({preventScroll:true});
    if (chat || previous.key === "/chief") requestAnimationFrame(() => {
      document.dispatchEvent(new Event("workspace:route"));
    });
    next.main.dispatchEvent(new Event("workspace:activate"));
  }

  function destination(event) {
    const link = event.target.closest("a[href]");
    if (!link || link.target || link.hasAttribute("download") || link.origin !== location.origin || link.hash) return;
    return tabKey(link);
  }
  function intent(event) {
    const key = destination(event);
    if (key && key !== active.key && !document.body.classList.contains("ws-agents-workspace")) void preload(key);
  }
  for (const name of ["pointerover","focusin","pointerdown"]) document.addEventListener(name, intent);
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const key = destination(event);
    if (!key || event.target.closest("dialog:not(#ws-drawer)")) return;
    if (document.body.classList.contains("ws-agents-workspace")) return;
    event.preventDefault();
    const request = ++revision;
    active.url = location.pathname + location.search + location.hash;
    if (key === active.key) {
      highlight(key);
      document.dispatchEvent(new Event("workspace:will-switch"));
      return;
    }
    const switchTo = next => {
      if (request !== revision) return;
      if (next) show(next, true, event.detail === 0);
      else location.assign(key);
    };
    if (screens.has(key)) switchTo(screens.get(key));
    else { highlight(key); preload(key).then(switchTo); }
  });
  history.replaceState({...history.state, workspaceTab:initial}, "", location.href);
  window.addEventListener("popstate", event => {
    revision++;
    const next = screens.get(event.state?.workspaceTab ?? tabKey(location));
    if (next && next !== active) show(next, false, false);
  });
  // Stop speculative fetches before navigation begins. A canceled navigation
  // leaves this document alive, so allow subsequent requests again.
  window.addEventListener("beforeunload", () => {
    pageLifetime.abort();
    setTimeout(() => {
      if (!pageHidden && pageLifetime.signal.aborted) pageLifetime = new AbortController();
    }, 0);
  });
  window.addEventListener("pagehide", () => {
    revision++;
    pageHidden = true;
    pageLifetime.abort();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      pageHidden = false;
      pageLifetime = new AbortController();
    }
  });

  if (navigator.connection?.saveData) return;
  const queue = [...tabs.keys()].filter(key => key !== initial);
  const idle = window.requestIdleCallback ?? (fn => setTimeout(fn, 16));
  window.addEventListener("pageshow", event => { if (event.persisted) idle(warm); });
  async function warm() {
    if (pageLifetime.signal.aborted || document.hidden || !queue.length) return;
    if (document.body.classList.contains("ws-agents-workspace")) return;
    await preload(queue.shift());
    if (queue.length) idle(warm);
  }
  if (document.body.classList.contains("ws-agents-workspace")) {
    document.addEventListener("workspace:teams-ready", () => idle(warm), { once: true });
  } else idle(warm);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) idle(warm); });
}

const initialTab = tabKey(location);
if (initialTab && sidebar && menu && $("main-content")) mountTabs(initialTab);
