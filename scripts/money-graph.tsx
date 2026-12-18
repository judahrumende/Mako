// Wallet Card, Prediction Market, Number Ticker and Animated Number adapted from BeUI.
// Copyright (c) 2026 Saurabh Chauhan, MIT, https://github.com/starc007/ui-components
import { useId, useRef, useState, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Figure } from "./workspace-figures";

type Point = { date: number; cents: number };
type Mode = "Daily" | "Cumulative";
const shortDate = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", month: "short", day: "numeric" });
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });
const format = { style: "currency", currency: "AUD", currencyDisplay: "code" } as const;
let mode: Mode = "Daily";
let masked = false;

function AnimatedNumber({ cents }: { cents: number }) {
  return <span className="money-ticker"><Figure value={cents / 100} locale="en-AU" format={money.resolvedOptions()} /></span>;
}

function MoneyGraph({ points, initial }: { points: Point[]; initial: number }) {
  const [view, setView] = useState(mode);
  const [hidden, setHidden] = useState(masked);
  const [index, setIndex] = useState(initial);
  const gradient = useId();
  const range = useRef<HTMLInputElement>(null);
  const last = points.length - 1;
  const cumulative = view === "Cumulative";
  let total = 0;
  const values = points.map(({cents}) => {
    total += cents;
    return cumulative ? total : cents;
  });
  const max = Math.max(1, ...values);
  const date = (i: number) => shortDate.format(points[i].date);
  const x = (i: number) => 1000 * i / last;
  const y = (i: number) => 148 - values[i] * 136 / max;
  const line = values.map((_, i) => !i ? 'M0 ' + y(i) :
    cumulative ? 'H' + x(i) + 'V' + y(i) : 'L' + x(i) + ' ' + y(i)).join(' ');
  function scrub(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse" && !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setIndex(Math.max(0, Math.min(last, Math.round(last * (event.clientX - rect.left) / rect.width))));
  }
  const amount = values[index];
  return <>
    <div className="money-tools">
      <div className="money-total">
        <span className="ws-money-value">{hidden ? "••••" : <AnimatedNumber cents={total} />}</span>
        <Button type="button" className="money-eye" aria-label={hidden ? "Show chart amounts" : "Hide chart amounts"}
          onClick={() => { masked = !hidden; setHidden(masked); }}>
          {hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>
      <RadioGroup className="money-modes" aria-label="Receipt view" value={view}
        onValueChange={next => { if (next === "Daily" || next === "Cumulative") { mode = next; setView(next); } }}>
        {["Daily", "Cumulative"].map(name => <Radio key={name} value={name}>{name}</Radio>)}
      </RadioGroup>
    </div>
    {hidden ? <div className="money-private">Chart amounts hidden</div> : <>
      <div className="money-scrub" onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId);
        range.current?.focus({ preventScroll: true });
        scrub(event);
      }} onPointerMove={scrub}>
        <svg aria-hidden="true" viewBox="0 0 1000 160" preserveAspectRatio="none">
          <defs><linearGradient id={gradient} x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".2" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".015" />
          </linearGradient></defs>
          {[12, 80, 148].map(at => <line key={at} x2="1000" y1={at} y2={at} className="money-guide" />)}
          <g key={view}>
            <path d={line + "V148H0Z"} style={{fill: 'url(#' + gradient + ')', stroke: "none"}} />
            <path d={line} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          </g>
          <line x1={x(index)} x2={x(index)} y1="0" y2="156" stroke="currentColor" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="money-dot" style={{left: x(index)/10 + "%", top: y(index)/1.6 + "%"}} />
      </div>
      <div className="money-scale" aria-hidden="true">
        <span>{date(0)}</span>{last > 3 && <span>{date(Math.floor(last/2))}</span>}<span>{date(last)}</span>
      </div>
      <div className="money-selected">
        <label className="ws-receipt-picker daily-receipt">
          <input ref={range} type="range" min={0} max={last} value={index}
            aria-label="Day on the money received chart"
            aria-valuetext={(cumulative ? "Through " : "") + date(index) + " UTC · AUD " + money.format(amount/100)}
            onChange={event => setIndex(event.target.valueAsNumber)} />
          {cumulative ? "Through " : ""}{date(index)} UTC
        </label>
        <Figure value={amount/100} format={format} />
      </div>
      {total === 0 && <p className="ws-meta">No confirmed deposits in this period.</p>}
    </>}
  </>;
}

class ReceiptGraph extends HTMLElement {
  root?: ReturnType<typeof createRoot>;
  disconnectedCallback() {
    queueMicrotask(() => {
      if (!this.isConnected) {
        this.root?.unmount();
        this.root = undefined;
      }
    });
  }
}
customElements.define("receipt-graph", ReceiptGraph);

export function receiptLine(points: Point[], selectedDate?: number, existing?: HTMLElement) {
  if (points.length < 2 || points.some(p => !Number.isFinite(p.date) || !Number.isSafeInteger(p.cents) || p.cents < 0)) {
    throw new Error("Invalid receipt trend");
  }
  const host = existing instanceof ReceiptGraph ? existing : new ReceiptGraph();
  host.className = "ws-receipt-plot";
  const root = host.root ??= createRoot(host);
  const selected = points.findIndex(p => p.date === selectedDate);
  const latest = points.map(p => p.cents > 0).lastIndexOf(true);
  const initial = selected >= 0 ? selected : latest >= 0 ? latest : points.length - 1;
  flushSync(() => root.render(<MoneyGraph key={points.length} points={points} initial={initial} />));
  return host;
}
