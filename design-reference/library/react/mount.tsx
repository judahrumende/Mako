import { ContactlessPaymentShowcase } from "./checkout/Showcase";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useState } from "react";
import { Composer, TactileButton } from "./Composer";
import { DeleteAction } from "./DeleteAction";
function Demo() {
  const [message, set] = useState("");
  return (
    <>
      {message && (
        <div className="ar-stack">
          <div className="ar-owner">{message}</div>
          <span className="ar-meta">Preview only · nothing sent</span>
        </div>
      )}
      <Composer onSend={({ text }) => set(text)} />
    </>
  );
}
function Continue() {
  const [done, set] = useState(false);
  return (
    <TactileButton className="mp-continue" onClick={() => set(!done)}>
      {done ? "Back" : "Continue →"}
    </TactileButton>
  );
}
const roots = new Map<HTMLElement, ReturnType<typeof createRoot>>();
export function mount(name: string) {
  const slot = document.createElement("div");
  if (name === "Owner checkout") slot.className = "owner-checkout";
  const root = createRoot(slot);
  roots.set(slot, root);
  flushSync(() => root.render(
    name === "Owner checkout" ? (
      <ContactlessPaymentShowcase />
    ) : name === "Composer" ? (
      <Demo />
    ) : name === "Tactile button" ? (
      <Continue />
    ) : (
      <DeleteAction />
    ),
  ));
  return slot;
}
export function clear() {
  roots.forEach((root) => root.unmount());
  roots.clear();
}
