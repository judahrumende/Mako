import { action } from "./workspace-library.js";

const root = document.documentElement;
const main = document.getElementById("main-content");
const toggle = action("Enter fullscreen", () => previous ? exit() : enter());
toggle.id = "live-fullscreen";
main.querySelector(".ws-heading").append(toggle);
let previous;
let idleTimer;

function reveal() {
  if (!previous) return;
  root.dataset.spectator = "active";
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!document.activeElement.closest("#live-fullscreen, .ar-segments")) {
      root.dataset.spectator = "idle";
    }
  }, 3000);
}

async function enter() {
  const scroll = { top: document.body.scrollTop, left: document.body.scrollLeft, behavior: "instant" };
  if (document.fullscreenEnabled) {
    toggle.disabled = true;
    try {
      await root.requestFullscreen();
    } catch {
      // Fall back to the same in-page layout if the browser denies fullscreen.
    } finally {
      toggle.disabled = false;
    }
  }
  previous = scroll;
  reveal();
  toggle.textContent = "Exit fullscreen";
  main.focus({ preventScroll: true });
  document.body.scrollTo({ top: 0, behavior: "instant" });
}

function restore() {
  const scroll = previous;
  previous = undefined;
  clearTimeout(idleTimer);
  delete root.dataset.spectator;
  toggle.textContent = "Enter fullscreen";
  toggle.focus({ preventScroll: true });
  document.body.scrollTo(scroll);
}

function exit() {
  if (document.fullscreenElement === root) {
    void document.exitFullscreen();
  } else {
    restore();
  }
}

for (const type of ["pointermove", "pointerdown", "focusin", "focusout"]) {
  document.addEventListener(type, reveal);
}
document.addEventListener("fullscreenchange", () => {
  if (previous && !document.fullscreenElement) restore();
});
document.addEventListener("keydown", event => {
  if (previous && event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) exit();
});
