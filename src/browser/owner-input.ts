import type { Page } from "playwright";
import type { BrowserInput } from "./agent-browser.js";
import { safeControlLabel } from "./control-labels.js";
import { sensitivePage } from "./page-safety.js";

type InputPage = {
  page: Page; protected: boolean; sensitive: boolean;
  lastStep?: string; pointer: { x: number; y: number } | null;
};

// Viewer input can operate ordinary controls. External submissions keep their own approval path.
export async function applyOwnerInput(session: InputPage, input: BrowserInput, authorize: () => void) {
  if (session.sensitive || session.protected || await sensitivePage(session.page))
    throw new Error("Sensitive input is unavailable in the viewer.");
  if (input.type === "click") {
    if (![input.x, input.y].every(Number.isFinite) || input.x < 0 || input.y < 0 || input.x >= 960 || input.y >= 720) throw new Error("Invalid pointer.");
    // Owner input cannot bypass the external submission gate.
    const step = await session.page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y)?.closest("a,button,input,select,textarea,[role=button]") as HTMLElement | null;
      return { role: element?.getAttribute("role") ?? element?.tagName.toLowerCase() ?? "control",
        label: element?.getAttribute("aria-label") ?? element?.innerText ?? "" };
    }, input);
    session.lastStep = session.protected ? "Owner click" : safeControlLabel(step.role, step.label);
    const submits = await session.page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y)?.closest("button,input");
      return element instanceof HTMLButtonElement && Boolean(element.form) && element.type === "submit" ||
        element instanceof HTMLInputElement && Boolean(element.form) && ["submit","image"].includes(element.type);
    }, input);
    if (submits) throw new Error("Use the approved submission workflow.");
    authorize();
    session.pointer = { x: input.x, y: input.y };
    await session.page.mouse.click(input.x, input.y);
  } else if (input.type === "scroll") {
    if (![input.deltaX, input.deltaY].every(Number.isFinite)) throw new Error("Invalid scroll.");
    authorize();
    await session.page.mouse.wheel(Math.max(-2000, Math.min(2000, input.deltaX)), Math.max(-2000, Math.min(2000, input.deltaY)));
  } else if (input.type === "key") {
    if (input.key === "Enter" && await session.page.evaluate(() => Boolean(document.activeElement?.closest("form")))) {
      throw new Error("Use the approved submission workflow.");
    }
    if (!["Enter", "Tab", "Escape", "Backspace", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(input.key)) throw new Error("Unsupported key.");
    authorize();
    await session.page.keyboard.press(input.key);
  } else if (input.type === "text") {
    if (input.text.length > 2000) throw new Error("Text exceeds limit.");
    authorize();
    await session.page.keyboard.insertText(input.text);
  } else throw new Error("Invalid browser input.");
  session.sensitive = session.protected || await sensitivePage(session.page);
}
