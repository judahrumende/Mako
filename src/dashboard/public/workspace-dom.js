export function el(tag, className, ...children) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  item.append(...children.filter(child => child !== null && child !== undefined));
  return item;
}

// AnimatedCounter wheel + BeUI Number Ticker (Saurabh Chauhan, MIT,
// github.com/starc007/ui-components, 9f19813), adapted for DOM and React.
// Keep one exact text value. Only the temporary visual layer rolls.
const FACES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const WHEEL = [...FACES, 0];
const mod = (n, m) => ((n % m) + m) % m;
const easeOut = "cubic-bezier(.16,1,.3,1)";
const rolls = new WeakMap();

export function rollDigits(host, text, previous = "", direction = 1) {
  rolls.get(host)?.();
  if (!/\d/.test(text) || text === previous || document.hidden ||
      matchMedia("(prefers-reduced-motion: reduce)").matches || !host.animate) return;
  const visual = el("span", "ws-roll");
  visual.setAttribute("aria-hidden", "true");
  const controls = [];
  // Align by place value, including when a thousands separator appears.
  const old = Array.from(previous).reverse();
  const glyphs = Array.from(text);
  glyphs.forEach((char, i) => {
    const cell = el("span", "ws-digit");
    visual.append(cell);
    cell.dataset.face = char;
    if (!/[0-9]/.test(char)) return;
    const prior = old[glyphs.length - 1 - i];
    const from = /[0-9]/.test(prior) ? Number(prior) : 0;
    const target = Number(char);
    if (target === from && previous) return;
    const distance = mod((target - from) * direction, 10);
    const faces = WHEEL.slice(0, distance + 1).map((_, step) => mod(from + step * direction, 10));
    if (direction < 0) faces.reverse();
    const strip = el("span", "ws-wheel");
    strip.dataset.faces = faces.join("\n");
    cell.append(strip);
    const shift = "translateY(-" + distance * 1.25 + "em)";
    const frames = [{transform: "translateY(0)", opacity: previous ? 1 : .45}, {transform: shift, opacity: 1}];
    if (direction < 0) frames.reverse();
    controls.push(strip.animate(frames, {
      duration: previous ? 230 : 310, delay: previous ? 0 : Math.min(i, 6) * 14,
      easing: easeOut, fill: "both",
    }));
  });
  if (!controls.length) return;
  host.append(visual);
  host.classList.add("ws-rolling");
  const clear = () => {
    if (rolls.get(host) !== clear) return;
    rolls.delete(host);
    controls.forEach(control => control.cancel());
    visual.remove();
    host.classList.remove("ws-rolling");
  };
  rolls.set(host, clear);
  Promise.allSettled(controls.map(control => control.finished)).then(clear);
  return clear;
}

export function metricText(value, host = el("span", "ws-number")) {
  const text = String(value);
  const previous = host.textContent;
  if (text === previous) return host;
  host.classList.add("ws-number");
  host.replaceChildren(el("span", "ws-number-text", text));
  if (/\d/.test(text)) rollDigits(host, text, previous, Number(value) < Number(previous) ? -1 : 1);
  return host;
}
