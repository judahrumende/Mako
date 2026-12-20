(() => {
  const key = "archipelago.theme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const choices = ["system", "light", "dark"];
  const defaultTheme = "light";
  let preference = defaultTheme;
  try {
    const saved = localStorage.getItem(key);
    if (choices.includes(saved)) preference = saved;
  } catch {}

  // Preview links follow navigation in this tab without changing the saved preference.
  const url = new URL(location.href);
  let preview = url.searchParams.get("theme");
  if (!["dark","light"].includes(preview)) preview = null;
  try {
    if (preview) sessionStorage.setItem("archipelago.previewTheme", preview);
    else preview = sessionStorage.getItem("archipelago.previewTheme");
  } catch {}
  function clearPreview(){
    preview = null;
    const current = new URL(location.href);
    if (current.searchParams.has("theme")) {
      current.searchParams.delete("theme");
      history.replaceState(history.state, "", current);
    }
    try { sessionStorage.removeItem("archipelago.previewTheme"); } catch {}
  }
  function apply() {
    const theme = preview || (preference === "system" ? (system.matches ? "dark" : "light") : preference);
    document.documentElement.classList.add("ac-scope");
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme==="light"?"#ffffff":"#171717");
    document.dispatchEvent(new Event("workspace:theme"));
  }

  window.archipelagoTheme = {
    get preference() { return preview || preference; },
    setPreference(next) {
      if (!choices.includes(next)) return;
      try { localStorage.setItem(key, next); } catch { return false; }
      clearPreview();
      preference = next;
      apply();
      return true;
    },
  };
  system.addEventListener("change", () => { if (preference === "system") apply(); });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) {
      clearPreview();
      preference = choices.includes(event.newValue) ? event.newValue : defaultTheme;
      apply();
    }
  });
  apply();

  // Match the saved desktop layout before the parser paints the compact rail.
  // The shell takes over resizing, keyboard focus and the drawer once mounted.
  if (matchMedia("(min-width: 68.75em)").matches) {
    const layout = new MutationObserver(() => {
      const sidebar = document.getElementById("ws-sidebar");
      if (!sidebar) return;
      layout.disconnect();
      const scope = document.body.classList.contains("ws-chief") ? "chief." : "";
      try {
        if (localStorage.getItem(`archipelago.${scope}sidebar.expanded.v1`) !== "false") {
          document.body.classList.add("ws-sidebar-docked");
          sidebar.hidden = false;
        }
      } catch {}
    });
    layout.observe(document.documentElement, {childList: true, subtree: true});
    document.addEventListener("DOMContentLoaded", () => layout.disconnect(), {once: true});
  }
})();
