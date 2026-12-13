import { action } from "./workspace-library.js";
import { el } from "./workspace-dom.js";

const theme = matchMedia("(prefers-color-scheme: light)");
const update = () => { document.documentElement.dataset.theme = theme.matches ? "light" : "dark"; };
update();
theme.addEventListener("change", update);

const form = document.querySelector("form");
const error = form.querySelector("[role=alert]");
const button = action("Request a quote", () => { error.hidden = true; }, "primary");
button.type = "submit";
form.querySelector("button").replaceWith(button);
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(form.action, {
      method: "POST", body: new URLSearchParams(new FormData(form)), credentials: "omit", redirect: "error",
    });
    if (response.status === 202) {
      const receipt = el("p", "", await response.text());
      receipt.tabIndex = -1;
      form.replaceWith(receipt);
      receipt.focus();
      return;
    }
    error.textContent = response.status === 409 ? "This preview is out of date. Ask for a new preview before trying again."
      : response.status === 429 ? "Wait a minute before trying again."
      : response.status === 400 ? "Check the organisation name, email and contact choice."
      : "The form is unavailable. Try again later.";
  } catch {
    error.textContent = "We couldn’t confirm your request. Check your connection and try again.";
  } finally {
    button.disabled = false;
  }
  error.hidden = false;
});
