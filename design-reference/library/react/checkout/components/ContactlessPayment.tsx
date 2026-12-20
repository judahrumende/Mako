"use client";

import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react/dist/ssr";
import {
  AnimatePresence,
  type MotionValue,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { WalletPicker } from "./WalletPicker";
import { CheckoutStatus } from "../CheckoutStatus";
import { useCardGesture } from "./useCardGesture";
import { cn } from "@/helpers/classname-helper";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

export type CardNetwork = "visa" | "mastercard" | "amex" | "workspace";

export type PaymentCard = {
  id: string;
  network: CardNetwork;
  /** Shown top left of the card, like "Debit" or "Gold". */
  label: string;
  last4: string;
  holder: string;
  /** Tailwind classes for the card's surface. */
  surfaceClassName: string;
  /** Whether the printing on the card is light or dark. */
  ink: "light" | "dark";
};

export type ContactlessPaymentProps = {
  cards: readonly PaymentCard[];
  showWallet?: boolean;
  /** What's being bought, like "Pro plan". */
  plan: string;
  /** The price, like "£24". */
  price: string;
  /** What the price is per, like "/month". */
  cadence?: string;
  /** A line under the price, like "Billed monthly". */
  note?: string;
  /** Plays the success chime. */
  sound?: boolean;
  /** Mark displayed on the printer. */
  appIcon?: ReactNode;
  /** A line of help under the wallet, hidden once paid. */
  hint?: ReactNode;
  confirmation?: { submitOnTap?: boolean; text: string; action: string; busy: boolean; submit: () => void; cancel: () => void };
  onPaid?: (card: PaymentCard) => void;
  className?: string;
};

/** Where the light falls on a card: the pointer across it, 0 to 1, and how bright the glare is. */
export type CardShine = {
  glare: MotionValue<number>;
  x: MotionValue<number>;
  y: MotionValue<number>;
};

const easeOut = [0.23, 1, 0.32, 1] as const;
const networkNames: Record<CardNetwork, string> = {
  workspace: "Mako",
  amex: "Amex",
  mastercard: "Mastercard",
  visa: "Visa",
};

/** How far the cards behind the front one drop and shrink, per step back. */
// Stack geometry adapted from Smooth UI Wallet Card, © 2024 Eduardo Calvo.
// MIT license https://github.com/educlopez/smoothui/blob/main/LICENSE
const DECK_STEP_Y = 13;
const DECK_STEP_SCALE = 0.05;
const RECEDE_ROTATE_X = 7;
const DECK_VISIBLE = 3;

/* -------------------------------------------------------------------------- */
/* Sound                                                                       */
/* -------------------------------------------------------------------------- */

let sharedAudioContext: AudioContext | null = null;

function getAudioContext() {
  if (typeof window === "undefined" || !("AudioContext" in window)) {
    return null;
  }

  sharedAudioContext ??= new AudioContext();

  if (sharedAudioContext.state === "suspended") {
    void sharedAudioContext.resume();
  }

  return sharedAudioContext;
}

/**
 * Two bright, bell-like notes a fourth apart, the second ringing on. Each
 * note is a sine with a couple of quieter overtones that die away faster,
 * which is what makes it sound struck rather than buzzed.
 */
function playChime() {
  const context = getAudioContext();

  if (!context) {
    return;
  }

  const start = context.currentTime + 0.01;
  const master = context.createGain();
  master.gain.value = 0.2;
  master.connect(context.destination);

  const notes = [
    { frequency: 1174.66, offset: 0, ring: 0.35 },
    { frequency: 1567.98, offset: 0.12, ring: 0.95 },
  ];
  const partials = [
    { level: 1, ratio: 1 },
    { level: 0.22, ratio: 2 },
    { level: 0.06, ratio: 3.01 },
  ];

  for (const note of notes) {
    for (const partial of partials) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + note.offset;
      const ring = note.ring / partial.ratio;

      oscillator.type = "sine";
      oscillator.frequency.value = note.frequency * partial.ratio;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(partial.level, at + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + ring);

      oscillator.connect(gain).connect(master);
      oscillator.start(at);
      oscillator.stop(at + ring + 0.05);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Marks                                                                       */
/* -------------------------------------------------------------------------- */

/** The four waves of the contactless symbol. */
export function ContactlessSymbol({
  className,
  strokeWidth = 2,
}: {
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth={strokeWidth}
      viewBox="0 0 21 24"
    >
      <path d="M5.45 9.11a4.5 4.5 0 0 1 0 5.78" />
      <path d="M8.51 6.54a8.5 8.5 0 0 1 0 10.92" />
      <path d="M11.58 3.97a12.5 12.5 0 0 1 0 16.07" />
      <path d="M14.64 1.39a16.5 16.5 0 0 1 0 21.21" />
    </svg>
  );
}

function CardChip() {
  const id = useId();

  return (
    <svg aria-hidden="true" className="w-[13cqw]" viewBox="0 0 40 30">
      <defs>
        <linearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#f1dfae" />
          <stop offset="0.35" stopColor="#c9a65a" />
          <stop offset="0.6" stopColor="#f4e6bc" />
          <stop offset="1" stopColor="#b28a3e" />
        </linearGradient>
      </defs>
      <rect
        fill={`url(#${id})`}
        height="29"
        rx="5"
        stroke="rgb(0 0 0 / 0.25)"
        width="39"
        x="0.5"
        y="0.5"
      />
      <path
        d="M0.5 10h11.5M0.5 20h11.5M28 10h11.5M28 20h11.5M12 0.5v29M28 0.5v29M12 15h16"
        stroke="rgb(70 48 12 / 0.4)"
      />
    </svg>
  );
}

function NetworkMark({
  ink,
  network,
}: {
  ink: PaymentCard["ink"];
  network: CardNetwork;
}) {
  if (network === "workspace") return <img alt="" src="/favicon.svg" className="pay-emblem" />;
  if (network === "mastercard") {
    return (
      <svg aria-hidden="true" className="w-[17cqw]" viewBox="0 0 38 24">
        <circle cx="12" cy="12" fill="#eb001b" r="12" />
        <circle cx="26" cy="12" fill="#f79e1b" r="12" />
        <path
          d="M19 2.25a12 12 0 0 1 0 19.5a12 12 0 0 1 0-19.5z"
          fill="#ff5f00"
        />
      </svg>
    );
  }

  if (network === "amex") {
    return (
      <span
        aria-hidden="true"
        className="flex flex-col items-center rounded-[0.6cqw] bg-[#016fd0] px-[1.4cqw] py-[1.3cqw] font-extrabold text-[2.9cqw] text-white leading-[0.95] tracking-[0.02em] shadow-[inset_0_0_0_0.3cqw_rgb(255_255_255/0.9)]"
      >
        <span>AMERICAN</span>
        <span>EXPRESS</span>
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "-skew-x-12 font-black text-[9.5cqw] leading-none tracking-[-0.03em]",
        ink === "light" ? "text-white" : "text-[#1a1f71]",
      )}
    >
      VISA
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Card face                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Light on the card: a faint band of sheen that drifts across as the card
 * tips, and a soft glare that follows the pointer.
 */
function CardSheen({ shine }: { shine?: CardShine }) {
  const centre = useMotionValue(0.5);
  const dark = useMotionValue(0);
  const x = shine?.x ?? centre;
  const y = shine?.y ?? centre;
  const sweep = useTransform(x, [0, 1], ["-10%", "10%"]);
  const sweepY = useTransform(y, [0, 1], ["-4%", "4%"]);
  const glareX = useTransform(x, [0, 1], ["-25%", "25%"]);
  const glareY = useTransform(y, [0, 1], ["-25%", "25%"]);

  return (
    <>
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-y-1/4 -left-1/2 w-[200%] bg-[linear-gradient(110deg,transparent_36%,rgb(255_255_255/0.035)_43%,rgb(255_255_255/0.09)_50%,rgb(255_255_255/0.035)_57%,transparent_64%)]"
        style={{ x: sweep, y: sweepY }}
      />
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute -top-1/2 -left-1/2 h-[200%] w-[200%] bg-[radial-gradient(circle_closest-side,rgb(255_255_255/0.12),rgb(255_255_255/0.05)_45%,transparent_80%)]"
        style={{ opacity: shine?.glare ?? dark, x: glareX, y: glareY }}
      />
    </>
  );
}

export function PaymentCardFace({
  card,
  className,
  shine,
  style,
}: {
  card: PaymentCard;
  className?: string;
  /** Moves the sheen and glare with the pointer. Static without it. */
  shine?: CardShine;
  style?: CSSProperties;
}) {
  const light = card.ink === "light";

  // The card sizes everything to its own width, so it reads the same at any size.
  return (
    <div className={cn("@container w-full", className)} style={style}>
      <div
        className={cn(
          "relative isolate aspect-[85.6/53.98] w-full select-none overflow-hidden rounded-[4.5cqw]",
          card.surfaceClassName,
          light ? "text-white" : "text-[#2b2418]",
        )}
      >
        {/* Grain, and a soft wash of light from the top left. */}
        <span
          aria-hidden="true"
          className="absolute inset-0 -z-10 bg-[url('/textures/plastic-noise.webp')] bg-[length:160px_160px] opacity-25 mix-blend-overlay"
        />
        <span
          aria-hidden="true"
          className="absolute inset-0 -z-10 bg-[radial-gradient(120%_120%_at_0%_0%,rgb(255_255_255/0.08),transparent_60%),linear-gradient(to_bottom,transparent_60%,rgb(0_0_0/0.08))]"
        />

        <div className="flex h-full flex-col justify-between p-[6cqw]">
          <div className="flex items-start justify-between">
            <span
              className={cn(
                "font-medium text-[4.2cqw] leading-none tracking-[0.01em]",
                light ? "text-white/80" : "text-current/75",
              )}
            >
              {card.label}
            </span>
            <ContactlessSymbol
              className={cn(
                "w-[5cqw]",
                light ? "text-white/70" : "text-current/60",
              )}
              strokeWidth={2.2}
            />
          </div>

          <CardChip />

          <div className="flex items-end justify-between gap-[3cqw]">
            <div className="flex min-w-0 flex-col gap-[1.6cqw]">
              <span className="font-medium font-mono text-[4.6cqw] leading-none tracking-[0.06em]">
                •••• {card.last4}
              </span>
              <span
                className={cn(
                  "truncate font-medium text-[3.2cqw] uppercase leading-none tracking-[0.14em]",
                  light ? "text-white/60" : "text-current/60",
                )}
              >
                {card.holder}
              </span>
            </div>
            <NetworkMark ink={card.ink} network={card.network} />
          </div>
        </div>

        <CardSheen shine={shine} />

        {/* A thin bevel catches the light around the edge. */}
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0 rounded-[inherit]",
            light
              ? "shadow-[inset_0_1px_0_rgb(255_255_255/0.18),inset_0_0_0_1px_rgb(255_255_255/0.08)]"
              : "shadow-[inset_0_1px_0_rgb(255_255_255/0.6),inset_0_0_0_1px_rgb(0_0_0/0.08)]",
          )}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Reader                                                                      */
/* -------------------------------------------------------------------------- */

function ReaderScreen({
  cadence,
  note,
  plan,
  price,
}: Pick<ContactlessPaymentProps, "cadence" | "note" | "plan" | "price">) {
  return (
    <div
      className={cn(
        "absolute inset-0 isolate overflow-hidden rounded-[14px] bg-[#080808] text-white shadow-[inset_0_1px_3px_rgb(0_0_0/0.9)] transition-[clip-path] duration-500 [transition-timing-function:cubic-bezier(0.77,0,0.175,1)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:bg-[linear-gradient(160deg,rgb(255_255_255/0.06),transparent_45%)] after:content-[''] motion-reduce:transition-none",
        "[clip-path:inset(0_0_calc(100%_-_5.25rem)_0_round_14px)]",
      )}
    >
      <div className="relative h-[5.25rem] p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="truncate font-medium text-[12px] text-white/55 leading-none">
              {plan}
            </span>
            <span className="flex items-baseline gap-1">
              <span className="font-number font-semibold text-[30px] leading-none tracking-[-0.02em]">
                {price}
              </span>
              {cadence ? (
                <span className="text-[12px] text-white/45">{cadence}</span>
              ) : null}
            </span>
          </div>
          {note ? (
            <span className="shrink-0 rounded-full bg-white/[0.07] px-2 py-1 font-medium text-[10px] text-white/55 leading-none">
              {note}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Deck                                                                        */
/* -------------------------------------------------------------------------- */

function DeckCard({
  card,
  depth,
  interactive,
  isFront,
  target,
  proximity,
  onPresent,
  onSwipe,
  ref,
  total,
}: {
  card: PaymentCard;
  depth: number;
  interactive: boolean;
  isFront: boolean;
  target: RefObject<HTMLDivElement | null>;
  proximity: MotionValue<number>;
  onPresent: (tap: boolean) => void;
  onSwipe: (direction: 1 | -1) => void;
  ref: (element: HTMLButtonElement | null) => void;
  total: number;
}) {
  const reduceMotion = useReducedMotion();
  const gesture = useCardGesture({
    front: isFront,
    reviewing: !interactive,
    target,
    proximity,
    onPresent,
    onSwipe,
  });
  const visible = isFront || (interactive && depth < DECK_VISIBLE);

  return (
    <motion.div
      animate={{
        opacity: visible ? 1 : 0,
        transform: `perspective(1400px) rotateX(${isFront || reduceMotion ? 0 : RECEDE_ROTATE_X}deg) translateY(${Math.min(depth, DECK_VISIBLE) * DECK_STEP_Y}px) scale(${1 - Math.min(depth, DECK_VISIBLE) * DECK_STEP_SCALE})`,
      }}
      className="absolute inset-x-0 top-0 mx-auto w-[var(--card-w)] origin-bottom"
      initial={false}
      ref={gesture.base}
      style={{ zIndex: total - depth }}
      transition={
        reduceMotion || isFront
          ? { duration: 0 }
          : { type: "spring", duration: 0.3, bounce: 0.1 }
      }
    >
      <motion.button
        aria-hidden={!isFront || !interactive}
        inert={!isFront || !interactive}
        aria-label={`Pay with ${networkNames[card.network]} ${card.label} ending ${card.last4}`}
        className={cn(
          "relative block w-full rounded-[calc(var(--card-w)*0.045)] text-left outline-none focus-visible:ring-2 focus-visible:ring-grayscale-12 focus-visible:ring-offset-4 focus-visible:ring-offset-grayscale-1 dark:focus-visible:ring-offset-grayscale-2",
          isFront && interactive
            ? "cursor-grab active:cursor-grabbing"
            : "cursor-default",
        )}
        ref={ref}
        style={gesture.position}
        {...(isFront && interactive ? gesture.handlers : {})}
        tabIndex={isFront && interactive ? 0 : -1}
        type="button"
      >
        {/* Card and shadows tip together, so they never come apart at the edge. */}
        <motion.div className="relative rounded-[inherit]" style={gesture.face}>
          {/* Resting shadow, and a softer, wider one when picked up. */}
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-[inherit] shadow-[0_1px_2px_rgb(0_0_0/0.18),0_4px_10px_-2px_rgb(0_0_0/0.18)]"
          />
          <motion.span
            aria-hidden="true"
            className="absolute inset-0 rounded-[inherit] shadow-[0_24px_40px_-12px_rgb(0_0_0/0.45),0_10px_16px_-8px_rgb(0_0_0/0.3)]"
            style={{ opacity: gesture.shadow }}
          />
          <PaymentCardFace card={card} shine={gesture.shine} />
          <motion.span
            animate={{ opacity: Math.min(depth, DECK_VISIBLE) * 0.12 }}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit] bg-black"
            initial={false}
            transition={{ duration: reduceMotion ? 0 : 0.18, ease: easeOut }}
          />
        </motion.div>
      </motion.button>
    </motion.div>
  );
}

/* -------------------------------------------------------------------------- */
/* Root                                                                        */
/* -------------------------------------------------------------------------- */

export function ContactlessPayment({
  appIcon,
  cadence,
  cards,
  className,
  hint,
  note,
  onPaid,
  confirmation,
  plan,
  price,
  showWallet = false,
  sound = true,
}: ContactlessPaymentProps) {
  const reduceMotion = useReducedMotion();
  const move = !reduceMotion;
  const [active, setActive] = useState(0);
  const [phase, setPhase] = useState<"idle" | "review" | "receipt">("idle");
  const proximity = useMotionValue(0);
  const reviewRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLDivElement>(null);
  const deckRef = useRef<HTMLElement>(null);
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const refocusRef = useRef(false);
  const receiptRef = useRef<HTMLDivElement>(null);
  const count = cards.length;
  const activeCard = cards[active];
  const interactive = phase === "idle";
  const cycle = useCallback(
    (direction: 1 | -1) => {
      if (!interactive) {
        return;
      }

      const deck = deckRef.current;
      refocusRef.current = Boolean(
        deck && document.activeElement && deck.contains(document.activeElement),
      );
      setActive((current) => (current + direction + count) % count);
    },
    [count, interactive],
  );

  // Keep focus on the front card as the deck turns under the keyboard.
  useEffect(() => {
    if (phase === "review") {
      reviewRef.current?.focus({ preventScroll: true });
      return;
    }
    if (phase === "receipt") {
      receiptRef.current?.focus();
      return;
    }
    if (!refocusRef.current) {
      return;
    }

    refocusRef.current = false;
    buttonsRef.current.get(cards[active].id)?.focus({ preventScroll: true });
  }, [active, cards, phase]);

  function startOver() {
    if (confirmation?.busy) return;
    confirmation?.cancel();
    refocusRef.current = true;
    proximity.jump(0);
    setPhase("idle");
  }

  function accept() {
    if (confirmation) return confirmation.submit();
    setPhase("receipt");
    if (sound) playChime();
    onPaid?.(activeCard);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      cycle(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      cycle(-1);
    }
  }

  if (phase === "receipt") {
    return (
      <div
        className="owner-receipt"
        ref={receiptRef}
        tabIndex={-1}
        aria-label="Owner payment receipt"
        role="region"
      >
        <CheckoutStatus
          logo={appIcon}
          plan={plan}
          billing={note ?? cadence}
          price={price}
          card={networkNames[activeCard.network] + " •••• " + activeCard.last4}
          printable={showWallet}
          onHome={startOver}
        />
      </div>
    );
  }

  return (
    <div
      data-phase={phase}
      onKeyDown={(event) => {
        if (phase === "review" && event.key === "Escape") startOver();
      }}
      className={cn(
        "relative flex w-full flex-col items-center [--card-w:18rem] max-[440px]:[--card-w:15.5rem]",
        className,
      )}
    >
      {/* The reader. */}
      <div className="relative z-10 rounded-[30px] bg-[#141414] p-3.5 shadow-[0_30px_50px_-24px_rgb(0_0_0/0.55),0_12px_20px_-12px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.08),inset_0_0_0_1px_rgb(255_255_255/0.04)] before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:bg-[url('/textures/plastic-noise.webp')] before:bg-[length:180px_180px] before:opacity-30 before:mix-blend-overlay before:content-['']">
        <div className="relative flex flex-col gap-3.5">
          <div className="relative pt-1" aria-hidden="true">
            <div className="flex justify-center gap-3">
              {[0, 1, 2, 3].map((index) => (
                <span
                  key={index}
                  className="size-[7px] rounded-full bg-[#262626]"
                >
                  <motion.span
                    className="block h-full rounded-full bg-white"
                    style={{ opacity: proximity }}
                  />
                </span>
              ))}
            </div>
          </div>

          <div className="relative flex flex-col gap-3.5">
            {/* Room for the screen at rest; it lies over everything below. */}
            <div aria-hidden="true" className="h-[5.25rem]" />

            <div
              className={cn(
                "relative grid h-[calc(var(--card-w)*0.6306+1.25rem)] w-[calc(var(--card-w)+1.25rem)] place-items-center rounded-[20px] bg-[radial-gradient(circle_at_50%_40%,#1d1d1d,#111)] shadow-[inset_0_1px_3px_rgb(0_0_0/0.8),inset_0_0_0_1px_rgb(255_255_255/0.03),0_1px_0_rgb(255_255_255/0.06)] transition-opacity duration-300",
              )}
              ref={targetRef}
            >
              <ContactlessSymbol
                className="relative h-14 w-12 text-[#3a3a3a] drop-shadow-[0_1px_0_rgb(255_255_255/0.05)]"
                strokeWidth={1.8}
              />
            </div>

            <ReaderScreen
              cadence={cadence}
              note={note}
              plan={plan}
              price={price}
            />
          </div>
        </div>
      </div>

      {/* The wallet. */}
      <div className="relative z-20 grid w-full justify-items-center pt-12">
        <section
          aria-label="Saved cards"
          aria-roledescription="carousel"
          className="relative col-start-1 row-start-1 h-[calc(var(--card-w)*0.6306+2.5rem)] w-full"
          inert={!interactive}
          onKeyDown={handleKeyDown}
          ref={deckRef}
        >
          {cards.map((card, index) => {
            const depth = (index - active + count) % count;

            return (
              <DeckCard
                card={card}
                depth={depth}
                interactive={interactive}
                isFront={depth === 0}
                key={card.id}
                onPresent={(tap) => {
                  setPhase("review");
                  if (tap && confirmation?.submitOnTap && !confirmation.busy) confirmation.submit();
                }}
                target={targetRef}
                proximity={proximity}
                onSwipe={cycle}
                ref={(element) => {
                  if (element) {
                    buttonsRef.current.set(card.id, element);
                  } else {
                    buttonsRef.current.delete(card.id);
                  }
                }}
                total={count}
              />
            );
          })}
        </section>

        {phase === "review" && (
          <div
            ref={reviewRef}
            tabIndex={-1}
            role="region"
            aria-label="Review payment"
            className="wallet-review"
          >
            <h2>Review payment</h2>
            <p>
              {plan} · {price}
              {cadence}
            </p>
            <p>
              {networkNames[activeCard.network]} {activeCard.label} ••••{" "}
              {activeCard.last4}
            </p>
            <p>{confirmation?.text ?? "Demo only. No money will be charged."}</p>
            <div>
              <button type="button" disabled={confirmation?.busy} onClick={startOver}>
                Cancel
              </button>
              <button type="button" disabled={confirmation?.busy} onClick={accept}>
                {confirmation?.busy ? "Saving…" : confirmation?.action ?? "Accept"}
              </button>
            </div>
          </div>
        )}
        {count > 1 && <div
          inert={!interactive}
          className={cn(
            "mt-1 flex w-[var(--card-w)] items-center justify-between gap-3",
            !interactive && "invisible",
          )}
        >
          <button
            aria-label="Previous card"
            className="grid size-8 shrink-0 place-items-center rounded-full border border-grayscale-4 bg-grayscale-1 text-grayscale-11 transition-[background-color,color,transform] duration-150 [transition-timing-function:cubic-bezier(0.23,1,0.32,1)] hover:bg-grayscale-3 hover:text-grayscale-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grayscale-7 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50 dark:bg-grayscale-3 dark:hover:bg-grayscale-4"
            disabled={!interactive}
            onClick={() => cycle(-1)}
            type="button"
          >
            <CaretLeftIcon size={14} weight="bold" />
          </button>

          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <div className="grid w-full place-items-center">
              <AnimatePresence initial={false} mode="popLayout">
                <motion.p
                  animate={{ opacity: 1, transform: "translateY(0px)" }}
                  className="col-start-1 row-start-1 truncate font-medium text-grayscale-12 text-xs"
                  exit={{
                    opacity: 0,
                    transform: move ? "translateY(-4px)" : "none",
                  }}
                  initial={{
                    opacity: 0,
                    transform: move ? "translateY(4px)" : "none",
                  }}
                  key={activeCard.id}
                  transition={{ duration: move ? 0.18 : 0, ease: easeOut }}
                >
                  {networkNames[activeCard.network]} {activeCard.label}{" "}
                  <span className="font-mono text-grayscale-10">
                    •••• {activeCard.last4}
                  </span>
                </motion.p>
              </AnimatePresence>
            </div>
            <div className="flex items-center gap-1.5">
              {cards.map((card, index) => (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 rounded-full transition-colors duration-200",
                    index === active ? "bg-grayscale-12" : "bg-grayscale-6",
                  )}
                  key={card.id}
                />
              ))}
            </div>
          </div>

          <button
            aria-label="Next card"
            className="grid size-8 shrink-0 place-items-center rounded-full border border-grayscale-4 bg-grayscale-1 text-grayscale-11 transition-[background-color,color,transform] duration-150 [transition-timing-function:cubic-bezier(0.23,1,0.32,1)] hover:bg-grayscale-3 hover:text-grayscale-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grayscale-7 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50 dark:bg-grayscale-3 dark:hover:bg-grayscale-4"
            disabled={!interactive}
            onClick={() => cycle(1)}
            type="button"
          >
            <CaretRightIcon size={14} weight="bold" />
          </button>
        </div>}

        {interactive && showWallet && (
          <WalletPicker cards={cards} active={active} select={index => {
            if (index === active) buttonsRef.current.get(activeCard.id)?.focus();
            else {
              refocusRef.current = true;
              setActive(index);
            }
          }} />
        )}
        {interactive && hint ? (
          <p className="mt-6 text-center text-grayscale-9 text-xs">{hint}</p>
        ) : null}
      </div>
    </div>
  );
}
