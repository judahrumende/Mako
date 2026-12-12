import NumberFlow, { type Format } from "@number-flow/react";
import { createRoot } from "react-dom/client";
import "./workspace-numbers.css";

type Options = { format?: Format; stale?: boolean; unavailable?: string };
const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
const nonce = document.querySelector("main")?.nonce;

export function Figure({ value, format, stale, initial }: Options & { value: number; initial?: number }) {
  const formatter = new Intl.NumberFormat(undefined, format);
  const text = formatter.format(value);
  return (
    <span className="ws-number" role="img" aria-label={text}>
      {stale || formatter.resolvedOptions().numberingSystem !== "latn" ? text : <>
        <span className="ws-number-text">{text}</span>
        <NumberFlow nonce={nonce} value={initial ?? value} format={format} aria-hidden="true" />
      </>}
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
