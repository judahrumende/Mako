const targets = [
  [7, 10000],
  [30, 200000],
  [90, 1000000],
  [180, 3000000],
  [365, 6000000],
];
const dayMs = 86400000;
export const cash = (c) =>
  "$" +
  (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0 });
export const city = (o) => o.place?.[0].split(",")[0] || "City unknown";

// Keep an unavailable read distinct from a confirmed zero balance.
export async function readPortfolio() {
  const response = await fetch("/api/mako-live", {
    cache: "no-store",
    signal: AbortSignal.timeout(2300),
  });
  if (!response.ok) throw Error("Portfolio unavailable");
  const snapshot = await response.json();
  if (!Array.isArray(snapshot.orders) || !Array.isArray(snapshot.businesses) ||
      !Number.isFinite(snapshot.now)) throw Error("Invalid portfolio");
  return snapshot;
}

export function summarize({ orders, now, startedAt }) {
  const top = new Map(),
    hot = new Map(),
    bins = Array.from({ length: 48 }, () => [0, 0]);
  let gross = 0,
    refunds = 0;
  for (const o of orders) {
    gross += o.cents;
    refunds += o.refunds;
    top.set(o.business, (top.get(o.business) || 0) + o.cents - o.refunds);
    if (o.place && o.cents > o.refunds) hot.set(o.place[0], (hot.get(o.place[0]) || 0) + 1);
    const bin = bins[47 - Math.floor((now - o.at) / 75000)];
    if (bin && o.exact) {
      bin[0] += o.cents - o.refunds;
      bin[1]++;
    }
  }
  const day =
    startedAt === null ? null : 1 + Math.floor((now - startedAt) / dayMs);
  const pace = targets.map(([d, target]) => {
    const cutoff = Math.min(now, startedAt + d * dayMs);
    const net =
      startedAt === null
        ? 0
        : orders.reduce(
            (n, o) =>
              o.at >= startedAt &&
              (o.exact ? o.at : Math.min(o.recorded, o.at + dayMs - 1)) <=
                cutoff
                ? n + o.cents - o.refunds
                : n,
            0,
          );
    return { d, target, net };
  });
  return { gross, refunds, top, hot, bins, day, pace };
}

export function updateGlobe(earth, orders, known, previous, queue) {
  const active = new Set(
    orders.filter((o) => o.cents > o.refunds).map((o) => o.key),
  );
  const locations = new Map();
  for (const o of orders) {
    if (!o.place || !active.has(o.key)) continue;
    locations.set(o.place[0], o.place);
    if (previous && !known.has(o.key) && o.recorded >= previous.now && o.recorded <= previous.now + 5000)
      queue.push({
        ...o,
        id: parseInt(o.key.slice(0, 6), 16),
        place: [city(o), ...o.place.slice(1)],
        value: cash(o.cents).slice(1),
      });
  }
  orders.forEach((o) => known.add(o.key));
  queue = queue.filter((o) => active.has(o.key));
  earth.markers([...locations.values()], active);
  return queue;
}

function tape(host, items) {
  const id = JSON.stringify(items);
  if (host.dataset.key === id) return;
  host.dataset.key = id;
  const strip = document.createElement("div");
  Array.from(
    { length: Math.max(6, items.length) },
    (_, i) => items[i % items.length],
  ).forEach((label, i) => {
    const chip = document.createElement("span");
    chip.textContent = label;
    chip.style.setProperty(
      "--bg",
      "var(--" + ["butter", "lilac", "mint", "coral"][i % 4] + ")",
    );
    strip.append(chip);
  });
  const repeat = strip.cloneNode(true);
  repeat.setAttribute("aria-hidden", "true");
  host.replaceChildren(strip, repeat);
}

export function updateTapes(receipts, cities, hot, day, excluded) {
  tape(receipts, [
    "✦ Mako",
    "USD receipts",
    day ? "Day " + day : "Clock not started",
    excluded ? excluded + " excluded" : "✦ Portfolio live",
  ]);
  tape(
    cities,
    hot.size
      ? [...hot.keys()].slice(-16).map((label) => label.split(",")[0])
      : ["✦ Order cities", "Awaiting locations", "✦ Mako"],
  );
}
