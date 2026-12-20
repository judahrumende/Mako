import { createRoot } from "react-dom/client";
import { PredictiveArcCanvas } from "@designcodeio/threeui";
import "@designcodeio/threeui/style.css";
import "./workspace-background.css";

function Scene() {
  return (
    <div className="shader-frame">
      <PredictiveArcCanvas
        variant="ribbon-field"
        speed={1.00}
        pointerAmount={1.00}
        smoothing={0.035}
        hue={0}
        saturation={1.00}
        brightness={1.00}
        opacity={1.00}
      />
    </div>
  );
}

const layer = document.createElement("div");
layer.id = "workspace-background";
layer.setAttribute("aria-hidden", "true");
document.body.prepend(layer);
const root = createRoot(layer);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

function displayScene() {
  root.render(document.hidden || reduced.matches ? null : <Scene />);
}

function forwardPointer(event: PointerEvent) {
  if (event.target instanceof Node && layer.contains(event.target)) return;
  layer.querySelector(".ribbon-field")?.dispatchEvent(new PointerEvent("pointermove", {
    clientX: event.clientX,
    clientY: event.clientY,
  }));
}

displayScene();
reduced.addEventListener("change", displayScene);
document.addEventListener("visibilitychange", displayScene);
window.addEventListener("pointermove", forwardPointer, { passive: true, capture: true });
window.addEventListener("pagehide", event => {
  if (event.persisted) return;
  window.removeEventListener("pointermove", forwardPointer, true);
  document.removeEventListener("visibilitychange", displayScene);
  reduced.removeEventListener("change", displayScene);
  root.unmount();
});
