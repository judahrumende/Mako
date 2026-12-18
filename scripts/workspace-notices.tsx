import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { toast, Toaster } from "sonner";
import { Figure } from "./workspace-numbers";
import "./workspace-notices.css";

const host = document.createElement("div");
document.body.append(host);
createRoot(host).render(<Toaster position="bottom-left" offset={16} closeButton />);

type Notice = {
  id: string;
  message: string;
  kind: "success" | "error" | "critical" | "info" | "payment" | "milestone" | "customer";
  reviewUrl?: string;
  payment?: { amountCents: number; label: string };
  onDismiss?: () => void;
  onReview?: React.MouseEventHandler<HTMLAnchorElement>;
};

export function hideNotice(id: string) {
  toast.dismiss(id);
}

function Payment({ amountCents, label }: NonNullable<Notice["payment"]>) {
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntering(false));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <>
    <Figure value={amountCents / 100} initial={entering ? 0 : undefined}
      format={{ style: "currency", currency: "AUD", currencyDisplay: "code" }} />
    <div>{label}</div>
  </>;
}

export function notify({ id, message, kind, payment, reviewUrl, onDismiss, onReview }: Notice) {
  const review = reviewUrl?.startsWith("/") ? URL.parse(reviewUrl, location.origin) : null;
  const persistent = kind === "critical";
  const show = kind === "critical" ? toast.warning : kind === "customer" ? toast :
    kind === "milestone" || kind === "payment" ? toast.success : toast[kind];
  show(payment ? <Payment {...payment} /> : message, {
    id,
    className: `ws-notice-${kind}`,
    onDismiss: notice => { if (!notice.delete) onDismiss?.(); },
    duration: persistent ? Infinity : 4000,
    action: review?.origin === location.origin && !review.pathname.startsWith("/api/")
      ? <a href={review.href} onClick={onReview}>Review</a> : undefined,
  });
}
