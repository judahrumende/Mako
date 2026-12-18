"use client";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
type Input = "keyboard" | "pointer";
type HoldSource = number | "Enter" | " ";
export function HoldToConfirmButton({
  onConfirm,
  duration = 1600,
  disabled = false,
  children = "Hold to delete",
}: {
  onConfirm: (input: Input) => void;
  duration?: number;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const active = useRef<{ source: HoldSource; timer: number } | null>(null);
  const mask = useRef<HTMLSpanElement>(null);
  const [holding, setHolding] = useState(false);
  function fill(pressed: boolean) {
    const node = mask.current;
    if (!node) return;
    const start = getComputedStyle(node).clipPath;
    node.getAnimations().forEach(animation => animation.cancel());
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    node.animate(
      [{ clipPath: start }, { clipPath: pressed ? "inset(0)" : "inset(0 100% 0 0)" }],
      { duration: pressed ? duration : 200, easing: pressed ? "linear" : "cubic-bezier(.23,1,.32,1)" },
    );
  }
  function cancel() {
    if (!active.current) return;
    clearTimeout(active.current.timer);
    active.current = null;
    setHolding(false);
    fill(false);
  }
  function begin(source: HoldSource) {
    if (disabled || active.current) return;
    setHolding(true);
    fill(true);
    const timer = window.setTimeout(() => {
      cancel();
      onConfirm(typeof source === "number" ? "pointer" : "keyboard");
    }, duration);
    active.current = { source, timer };
  }
  function release({ pointerId }: React.PointerEvent) {
    if (active.current?.source === pointerId) cancel();
  }
  useEffect(() => {
    if (disabled) cancel();
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      if (active.current) clearTimeout(active.current.timer);
    };
  }, [disabled]);
  return (
    <button
      type="button"
      className="mp-hold"
      disabled={disabled}
      aria-busy={holding}
      onBlur={cancel}
      onPointerDown={(e) => {
        if (e.isPrimary && e.button === 0 && !active.current) {
          e.currentTarget.setPointerCapture(e.pointerId);
          begin(e.pointerId);
        }
      }}
      onPointerMove={(e) => {
        if (active.current?.source !== e.pointerId) return;
        const b = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < b.left - 8 ||
          e.clientX > b.right + 8 ||
          e.clientY < b.top - 8 ||
          e.clientY > b.bottom + 8
        )
          cancel();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={(e) => {
        if (e.key === "Escape") cancel();
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (!e.repeat) begin(e.key);
        }
      }}
      onKeyUp={(e) => {
        if (active.current?.source === e.key) cancel();
      }}
    >
      {children}
      <span aria-hidden ref={mask}>
        {children}
      </span>
    </button>
  );
}
export function UndoNotice({
  message = "Draft deleted",
  duration = 5000,
  onUndo,
  onExpire,
}: {
  message?: string;
  duration?: number;
  onUndo: (input: Input) => void;
  onExpire: () => void;
}) {
  const expire = useEffectEvent(onExpire);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    timer.current = window.setTimeout(() => expire(), duration);
    return () => clearTimeout(timer.current);
  }, [duration]);
  return (
    <div role="status" className="mp-notice flex items-center justify-between gap-2">
      {message}
      <button
        type="button"
        autoFocus
        className="mp-undo"
        onKeyDown={(e) => {
          if (e.repeat && e.key === "Enter") e.preventDefault();
        }}
        onClick={(e) => {
          clearTimeout(timer.current);
          onUndo(e.detail ? "pointer" : "keyboard");
        }}
      >
        ↶ Undo
        <span aria-hidden style={{ transitionDuration: duration + "ms" }}>
          ↶ Undo
        </span>
      </button>
    </div>
  );
}
export function DeleteAction() {
  const [stage, set] = useState<"idle" | "undo" | "closed">("idle");
  const example = useRef<HTMLDivElement>(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (restore.current) example.current?.querySelector("button")?.focus({ preventScroll: true });
    restore.current = false;
  }, [stage]);
  function reset() {
    restore.current = true;
    set("idle");
  }
  return (
    <div className="mp-surface mp-delete-example" ref={example}>
      {stage === "idle" ? (
        <HoldToConfirmButton onConfirm={() => set("undo")} />
      ) : stage === "undo" ? (
        <UndoNotice onUndo={reset} onExpire={() => {
          restore.current = Boolean(example.current?.contains(document.activeElement));
          set("closed");
        }} />
      ) : (
        <button type="button" onClick={reset}>
          Reset example
        </button>
      )}
    </div>
  );
}
