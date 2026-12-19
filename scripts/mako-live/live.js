import contrast from "./icons/contrast.svg";

// Run before the header paints. Live never writes the workspace preference.
const key = "mako.live.theme";
const system = matchMedia("(prefers-color-scheme: dark)");
let preference;
try {
  preference = localStorage.getItem(key);
} catch {}

function applyTheme() {
  const dark = preference === "dark" || (preference !== "light" && system.matches);
  document.body.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]').content = dark ? "#151419" : "#f8f8f6";
  document.getElementById("theme")?.setAttribute("aria-pressed", String(dark));
}

applyTheme();
system.addEventListener("change", applyTheme);
window.addEventListener("storage", (event) => {
  if (event.key !== key && event.key !== null) return;
  preference = event.newValue;
  applyTheme();
});
document.addEventListener("DOMContentLoaded", () => {
  const button = document.getElementById("theme");
  button.innerHTML = contrast + "<span>Dark mode</span>";
  button.onclick = () => {
    preference = document.body.classList.contains("dark") ? "light" : "dark";
    applyTheme();
    try {
      localStorage.setItem(key, preference);
    } catch {}
  };
  applyTheme();
  void import("./main");
}, { once: true });
