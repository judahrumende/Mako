"use client";

import { HouseIcon } from "@phosphor-icons/react/dist/ssr";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { ReceiptPrinter, type ReceiptPrinterStage } from "@/components/ReceiptPrinter";
import { TactileButton } from "../Composer";

type Props = {
  logo?: ReactNode;
  plan: string;
  price: string;
  billing?: string;
  card: string;
  onHome: () => void;
};

export function CheckoutStatus({
  logo,
  plan,
  price,
  billing,
  card,
  onHome,
}: Props) {
  const reduced = useReducedMotion();
  const [stage, setStage] = useState<ReceiptPrinterStage>(reduced ? "complete" : "processing");
  useEffect(() => {
    if (reduced) setStage("complete");
  }, [reduced]);

  return (
    <ReceiptPrinter.Root stage={stage} feedMotion="stepped" animate={!reduced}>
      <ReceiptPrinter.Machine>
        <ReceiptPrinter.Header>
          <div className="printer-logo">{logo}</div>
          <TactileButton className="printer-home" onClick={onHome}>
            <HouseIcon aria-hidden="true" size={13} weight="fill" /> Home
          </TactileButton>
        </ReceiptPrinter.Header>
        <ReceiptPrinter.Screen>
          <motion.div
            className="space-y-4"
            initial={reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: reduced ? 0 : .24, ease: [.23, 1, .32, 1] }}
            onAnimationComplete={() => setStage(current => current === "processing" ? "printing" : current)}
          >
            <div className="flex justify-between gap-2">
              <div>
                <p className="font-medium">{plan}</p>
                <p className="text-xs opacity-70">{billing}</p>
              </div>
              <strong>{price}</strong>
            </div>
            <ReceiptPrinter.Status />
          </motion.div>
        </ReceiptPrinter.Screen>
      </ReceiptPrinter.Machine>
      <ReceiptPrinter.Output onFeedComplete={() => setStage("complete")}>
        <ReceiptPrinter.Paper className="printer-paper">
          <h2>Receipt</h2>
          <p>Archipelago · Demo</p>
          <hr />
          <p>{plan}</p>
          <p>{billing}</p>
          <p>{card}</p>
          <hr />
          <dl>
            <div className="flex justify-between gap-2 font-semibold">
              <dt>Total paid</dt>
              <dd>{price}</dd>
            </div>
          </dl>
          <p className="mt-6">Thanks for your order.</p>
          <p className="text-xs opacity-70">No money was charged.</p>
        </ReceiptPrinter.Paper>
      </ReceiptPrinter.Output>
    </ReceiptPrinter.Root>
  );
}
