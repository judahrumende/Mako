import { useLayoutEffect, useRef } from "react";
import { rollDigits } from "../src/dashboard/public/workspace-dom.js";
type Format = Intl.NumberFormatOptions;
import { createRoot } from "react-dom/client";
import "./workspace-numbers.css";

type Options = { format?: Format; stale?: boolean; unavailable?: string };
const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
export function Figure({ value, format, stale, initial, locale }: Options & { value: number; initial?: number; locale?: string }) {
  const formatter = new Intl.NumberFormat(locale, format);
  const text = formatter.format(value);
  const host = useRef<HTMLSpanElement>(null);
  const previous = useRef({ text: initial === undefined ? "" : formatter.format(initial), value: initial ?? 0 });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { text, value };
    if (!stale && host.current) return rollDigits(host.current, text, before.text, value < before.value ? -1 : 1);
  }, [text, value, stale]);
  return (
    <span ref={host} className="ws-number" role="img" aria-label={text}>
      <span className="ws-number-text">{text}</span>
    </span>
  );
}

export function setNumber(host: HTMLElement, value: number | null, options: Options = {}) {
  let root = roots.get(host);
  if (!root) {
    root = createRoot(host);
    roots.set(host, root);
  }
  root.render(value === null || !Number.isFinite(value)
    ? options.unavailable ?? "Unavailable"
    : <Figure value={value} {...options} />);
  return host;
}

export function audNumber(cents: number | null, host = document.createElement("span"), stale = false) {
  return setNumber(host, cents === null ? null : cents / 100, {
    format: { style: "currency", currency: "AUD", currencyDisplay: "code" }, stale,
  });
}
