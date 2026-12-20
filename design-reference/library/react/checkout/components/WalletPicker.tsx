// Bento Payments, adapted from Blank by Craftwork. © 2026 Craftwork.
// Craftwork License, project use only, no resale. https://craftwork.design/license#components
import { WalletIcon } from "@phosphor-icons/react/dist/ssr";
import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import type { PaymentCard } from "./ContactlessPayment";

const wires = [
  "M88 32H136Q152 32 152 48V58",
  "M248 32H200Q184 32 184 48V58",
  "M88 108H136Q152 108 152 92V82",
  "M248 108H200Q184 108 184 92V82",
];

export function WalletPicker({ cards, active, select }: {
  cards: readonly PaymentCard[];
  active: number;
  select: (index: number) => void;
}) {
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  return (
    <div className="payment-methods">
      <button type="button" aria-expanded={open} aria-controls="wallet-choices"
        onClick={() => setOpen(!open)}>
        <WalletIcon size={18} /> {open ? "Hide cards" : "All cards"}
      </button>
      {open && <div id="wallet-choices" role="group" aria-label="Demo cards">
        <svg viewBox="0 0 336 140" preserveAspectRatio="none" fill="none" aria-hidden="true">
          {cards.map(({ id }, index) => (
            <motion.path key={id} d={wires[index]} stroke="currentColor"
              opacity={active === index ? 1 : 0.22}
              initial={reduced ? false : { pathLength: 0 }} animate={{ pathLength: 1 }}
              transition={{ duration: reduced ? 0 : .28 }} />
          ))}
        </svg>
        <span aria-hidden="true"><WalletIcon size={22} /></span>
        {cards.map(({ id, label, last4 }, index) => (
          <button key={id} type="button" aria-pressed={active === index}
            onClick={() => { setOpen(false); select(index); }}>
            {label}<small>•• {last4}</small>
          </button>
        ))}
      </div>}
    </div>
  );
}
