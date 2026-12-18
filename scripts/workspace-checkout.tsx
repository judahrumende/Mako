import { createRoot } from "react-dom/client";
import { ContactlessPaymentShowcase } from "../design-reference/library/react/checkout/Showcase";
import "./workspace-checkout.css";

const wallet = document.querySelector(".owner-checkout");
if (wallet) {
  const root = createRoot(wallet);
  root.render(<ContactlessPaymentShowcase nonce={wallet.closest("main")?.nonce} />);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) root.unmount();
  });
}
