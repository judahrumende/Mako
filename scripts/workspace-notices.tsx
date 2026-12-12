import { createRoot } from "react-dom/client";
import { toast, Toaster } from "sonner";
import "./workspace-notices.css";

const host = document.createElement("div");
document.body.append(host);
createRoot(host).render(<Toaster position="bottom-left" offset={16} closeButton />);

type Notice = {
  id: string;
  message: string;
  kind: "success" | "error" | "critical" | "info";
  reviewUrl?: string;
  onDismiss?: () => void;
  onReview?: React.MouseEventHandler<HTMLAnchorElement>;
};

export function hideNotice(id: string) {
  toast.dismiss(id);
}

export function notify({ id, message, kind, reviewUrl, onDismiss, onReview }: Notice) {
  const review = reviewUrl?.startsWith("/") ? URL.parse(reviewUrl, location.origin) : null;
  const persistent = kind === "critical";
  toast[persistent ? "warning" : kind](message, {
    id,
    onDismiss: notice => { if (!notice.delete) onDismiss?.(); },
    duration: persistent ? Infinity : 4000,
    action: review?.origin === location.origin && !review.pathname.startsWith("/api/")
      ? <a href={review.href} onClick={onReview}>Review</a> : undefined,
  });
}
