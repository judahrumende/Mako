import { createRoot } from "react-dom/client";
import { ContactlessPaymentShowcase } from "../design-reference/library/react/checkout/Showcase";
import "./workspace-checkout.css";

const wallet = document.querySelector(".owner-checkout");
if (wallet) {
  const root = createRoot(wallet);
  root.render(<ContactlessPaymentShowcase workspace nonce={wallet.closest("main")?.nonce} />);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) root.unmount();
  });
}

const back = document.querySelector<HTMLAnchorElement>(".checkout-preview main > a");
if (back && new URLSearchParams(location.search).get("from") === "billing") {
  back.href = "/finance?tab=checkout";
  back.textContent = "← Billing";
}
