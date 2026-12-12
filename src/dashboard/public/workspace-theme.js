(() => {
  const background = document.createElement("link");
  background.rel = "stylesheet";
  background.href = "/workspace-background.css";
  document.head.append(background);
  document.addEventListener("DOMContentLoaded", () => import("./workspace-background.js"), { once: true });
  const key = "archipelago.theme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const choices = ["system", "light", "dark"];
  let preference = "dark";
  try {
    const saved = localStorage.getItem(key);
    if (choices.includes(saved)) preference = saved;
  } catch {}

  function apply() {
    const theme = preference === "system" ? (system.matches ? "dark" : "light") : preference;
    document.documentElement.classList.add("ac-scope");
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0d0f13" : "#fafafa");
    document.dispatchEvent(new Event("workspace:theme"));
  }

  window.archipelagoTheme = {
    get preference() { return preference; },
    setPreference(next) {
      if (!choices.includes(next)) return;
      try { localStorage.setItem(key, next); } catch { return false; }
      preference = next;
      apply();
      return true;
    },
  };
  system.addEventListener("change", () => { if (preference === "system") apply(); });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) {
      preference = choices.includes(event.newValue) ? event.newValue : "dark";
      apply();
    }
  });
  apply();
})();
