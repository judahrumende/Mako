import { createRoot } from "react-dom/client";
import { HoldToConfirmButton, UndoNotice } from "../design-reference/library/react/DeleteAction";
import "./workspace-delete.css";

type RecentsActions = {
  onConfirm: () => void;
  onUndo: () => void;
  onExpire: () => void;
};

export function mountRecents(host: HTMLElement, actions: RecentsActions) {
  const root = createRoot(host);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) root.unmount();
  });
  return (stage: "empty" | "ready" | "pending") => {
    root.render(stage === "pending" ? (
      <UndoNotice message="Recents cleared" onUndo={actions.onUndo} onExpire={actions.onExpire} />
    ) : stage === "ready" ? (
      <HoldToConfirmButton onConfirm={actions.onConfirm}>Hold to clear recents</HoldToConfirmButton>
    ) : null);
  };
}
