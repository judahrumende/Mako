"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
type Input = "keyboard" | "pointer";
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
  const timer = useRef<number | null>(null);
  const pointer = useRef<number | null>(null);
  const [holding, set] = useState(false);
  function cancel() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pointer.current = null;
    set(false);
  }
  function begin(input: Input) {
    if (disabled || timer.current !== null) return;
    set(true);
    timer.current = window.setTimeout(() => {
      cancel();
      onConfirm(input);
    }, duration);
  }
  useEffect(() => {
    if (disabled) cancel();
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      if (timer.current !== null) clearTimeout(timer.current);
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
        if (e.isPrimary && e.button === 0 && !holding) {
          pointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          begin("pointer");
        }
      }}
      onPointerMove={(e) => {
        if (pointer.current !== e.pointerId) return;
        const b = e.currentTarget.getBoundingClientRect();
        if (
          e.clientX < b.left - 8 ||
          e.clientX > b.right + 8 ||
          e.clientY < b.top - 8 ||
          e.clientY > b.bottom + 8
        )
          cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(e) => {
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          if (!e.repeat) begin("keyboard");
        }
      }}
      onKeyUp={(e) => {
        if (["Enter", " "].includes(e.key)) cancel();
      }}
    >
      {children}
      <span aria-hidden style={{ animationDuration: duration + "ms" }}>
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
  useEffect(() => {
    const timer = setTimeout(onExpire, duration);
    return () => clearTimeout(timer);
  }, [duration, onExpire]);
  return (
    <div role="status" className="flex items-center justify-between gap-2">
      {message}
      <button
        type="button"
        autoFocus
        className="mp-undo"
        onClick={(e) => onUndo(e.detail ? "pointer" : "keyboard")}
      >
        ↶ Undo
        <span aria-hidden style={{ animationDuration: duration + "ms" }}>
          ↶ Undo
        </span>
      </button>
    </div>
  );
}
export function DeleteAction() {
  const [stage, set] = useState("idle");
  return (
    <div className="mp-surface">
      {stage === "idle" ? (
        <HoldToConfirmButton onConfirm={() => set("undo")} />
      ) : stage === "undo" ? (
        <UndoNotice onUndo={() => set("idle")} onExpire={() => set("closed")} />
      ) : (
        <button type="button" onClick={() => set("idle")}>
          Reset example
        </button>
      )}
    </div>
  );
}
