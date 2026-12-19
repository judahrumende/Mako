import { cash, city, summarize, updateTapes, updateGlobe, readPortfolio } from "./portfolio";
import { globe } from "./globe";
import bag from "./icons/shopping-bag.svg";
import star from "./icons/star.svg";
import shop from "./icons/store.svg";
import tag from "./icons/tag.svg";
import play from "./icons/play.svg";
import pause from "./icons/pause.svg";
const $ = (q) => document.querySelector(q),
  fmt = (n) => n.toLocaleString("en-US"),
  usd = (n) => "$" + fmt(n);
let stopped = false,
  reduce = matchMedia("(prefers-reduced-motion:reduce)"),
  quiet = () =>
    stopped || reduce.matches || document.hidden || $("dialog").open;
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import AnimatedCounter from "./counter";
const counters = new WeakMap();
function roll(el, value, prefix = "", decimals = 0) {
  const label = prefix + value.toLocaleString("en-US", {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals
  });
  if (el.dataset.n === label) return;
  el.dataset.n = label;
  if (!counters.has(el)) counters.set(el, createRoot(el));
  counters.get(el).render(
    createElement(
      MotionConfig,
      { nonce: $("main").nonce, reducedMotion: "user" },
      createElement(AnimatedCounter, {
        value,
        decimals,
        prefix: prefix || undefined,
      }),
    ),
  );
}
const colors = ["orange", "lilac", "lilac", "coral", "orange"];
const modal = $("dialog"),
  article = $("article");
let data,
  earth,
  stale = false,
  busy = false,
  known = new Set(),
  queue = [],
  lastFlight = -Infinity,
  resuming = false;
function el(tag, text, cls) {
  const n = document.createElement(tag);
  n.textContent = text ?? "";
  if (cls) n.className = cls;
  return n;
}
for (const [name, icon, bg, fg] of [
  ["Gross USD", bag, "var(--butter)", "#345ad0"],
  ["Businesses", shop, "var(--lilac)", "#410d4b"],
  ["Avg order USD", tag, "var(--mint)", "#004c38"],
  ["Refunds USD", star, "#e8d6f9", "#a73400"],
]) {
  const card = el("div", "", "card"),
    number = el("div");
  card.style.setProperty("--bg", bg);
  card.style.setProperty("--fg", fg);
  number.innerHTML = icon;
  number.append(el("span", "—"));
  card.append(number, el("label", name));
  $(".cards").append(card);
}
function metric(node, cents, prefix = "") {
  const decimals = cents % 100 ? 2 : 0;
  roll(node, cents / 100, prefix, decimals);
  const len = node.dataset.n.length;
  if (node.id === "cash")
    node.style.transform = "scaleX(" + Math.min(0.91, 9 / len) + ")";
  else
    node.parentElement.style.transform =
      "scaleX(" + Math.min(0.88, 7 / (len + 1)) + ")";
}
function rankings(sel, items, isMoney, empty) {
  const host = $(sel);
  host.replaceChildren();
  const ranked = [...items].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (!ranked.length) host.append(el("small", empty, "empty"));
  ranked.forEach(([name, value], i) => {
    const row = el("div", "", "row"),
      bar = el(isMoney ? "div" : "u", isMoney ? name : "");
    bar.style.setProperty(
      "--w",
      ((isMoney ? 100 : 53) * value) / Math.max(1, ranked[0][1]) + "%",
    );
    bar.style.setProperty("--bg", "var(--" + colors[i] + ")");
    row.append(el("em", i + 1));
    if (!isMoney) row.append(el("span", name.split(",")[0]));
    row.title = name;
    row.append(bar, el("b", isMoney ? cash(value) : fmt(value)));
    host.append(row);
  });
}
function paint(snapshot) {
  const { orders, businesses, excluded } = snapshot;
  const { gross, refunds, top, hot, bins, day, pace } = summarize(snapshot);
  const sum = gross - refunds;
  metric($("#cash"), sum, "$");
  roll($("#count"), orders.length);
  document
    .querySelectorAll("#left .card>div>span")
    .forEach((n, i) =>
      metric(
        n,
        [
          gross,
          businesses.length * 100,
          Math.round(gross / (orders.length || 1)),
          refunds,
        ][i],
      ),
    );
  rankings("#ranks", top, true, "No confirmed USD payments yet");
  rankings("#cities", hot, false, "No recorded order cities yet");
  updateTapes($("#tape"), $("#places"), hot, day, excluded);
  for (const k of [0, 1]) {
    const m = Math.max(1, ...bins.map((b) => b[k]));
    $(k ? ".dots" : ".chart").replaceChildren(
      ...bins.map((bin) => {
        const bar = el("div");
        bar.title = k ? bin[k] + " orders" : cash(bin[k]);
        bar.style.height = (bin[k] / m) * 100 + "%";
        return bar;
      }),
    );
  }
  const last = orders.at(-1);
  $("#latest").replaceChildren(
    ...(last
      ? [
          el("span", city(last)),
          el("b", last.business),
          el("b", cash(last.cents - last.refunds)),
        ]
      : [el("b", "Awaiting first payment")]),
  );
  const goalRows = pace.map(({ target, net, d }) => {
    const row = el("div", "", "row"),
      bar = el("div");
    bar.style.setProperty("--w", Math.min(100, net / target) + "%");
    bar.style.setProperty(
      "--bg",
      net >= target * 100 ? "var(--blue)" : "var(--lilac)",
    );
    row.append(el("span", d + " days"), bar, el("b", usd(target)));
    return row;
  });
  $("#goals").replaceChildren(...goalRows);
  const next = pace.find((x) => x.d >= day);
  $("#chief").replaceChildren(
    el("span", day ? "Day " + day : "Goals"),
    el(
      "b",
      !day
        ? "Clock not started"
        : next
          ? cash(Math.max(0, next.target * 100 - next.net)) +
            " to day " +
            next.d
          : "View results",
    ),
    el("b", "↗"),
  );
  queue = updateGlobe(earth, orders, known, data, queue);
  data = { ...snapshot, pace, gross, refunds };
}
function arrive() {
  if (!queue.length || stopped || document.hidden || modal.open || stale)
    return;
  if (performance.now() - lastFlight < 2400) return;
  lastFlight = performance.now();
  earth.arrive(queue.shift());
}
function status() {
  const label = stopped
    ? "PAUSED"
    : stale
      ? data
        ? "STALE"
        : "OFFLINE"
      : data
        ? "LIVE"
        : "LOADING";
  $("header b").innerHTML = "<i></i>" + label;
  $("header b").title = data
    ? "Updated " + new Date(data.now).toISOString()
    : "USD receipts unavailable";
  $("time").title = data
    ? "Last confirmed refresh " + new Date(data.now).toISOString() +
      " · Latest receipt observation " + (data.orders.length
        ? new Date(Math.max(...data.orders.map(o => o.recorded))).toISOString()
        : "none")
    : "No confirmed refresh";
  $("time").textContent =
    new Date(data ? data.now : Date.now())
      .toISOString()
      .slice(11, 19) + " UTC";
}
async function refresh() {
  if (busy || stopped || document.hidden) return;
  busy = true;
  try {
    const snapshot = await readPortfolio();
    if (snapshot.unavailable?.length) throw Error("Partial portfolio unavailable");
    if (!stopped) {
      // Reconnects and resumes backfill history without replaying old flights.
      if (stale || resuming) {
        queue = [];
        data = undefined;
      }
      paint(snapshot);
      stale = false;
      resuming = false;
      arrive();
    }
  } catch {
    stale = true;
  } finally {
    busy = false;
    status();
  }
}
function show(title) {
  article.replaceChildren(el("h2", title));
  modal.showModal();
  modal.scrollTop = 0;
  if (!data || stale)
    article.append(
      el(
        "p",
        data
          ? "Last confirmed records. Refresh unavailable."
          : "Could not load USD receipts.",
      ),
    );
  return !!data;
}
$("#close").onclick = () => modal.close();
$("#details").onclick = $("#latest").onclick = () => {
  if (!show("Order history")) return;
  article.append(
    el(
      "p",
      cash(data.gross) +
        " collected − " +
        cash(data.refunds) +
        " refunded or reversed = " +
        cash(data.gross - data.refunds) +
        " net.",
    ),
  );
  article.append(
    el(
      "p",
      "Reconciled USD customer receipts. " +
        data.excluded +
        " excluded for review. Charts use timed receipts. City centres are approximate.",
    ),
  );
  for (const o of data.orders.slice().reverse()) {
    const row = el("div", "", "row");
    row.append(
      el("span", new Date(o.at).toISOString().slice(0, 10)),
      el("span", o.business + " · " + (o.place?.[0] || "City unknown")),
      el("b", cash(o.cents) + (o.refunds ? " − " + cash(o.refunds) : "")),
    );
    article.append(row);
  }
};
$("#chief").onclick = () => {
  if (!show("Portfolio pace")) return;
  article.append(
    el(
      "p",
      data.startedAt
        ? "From " +
            new Date(data.startedAt).toUTCString() +
            ". Net receipts by deadline, corrected for subsequent reversals and refunds."
        : "The USD clock has not started. All-time receipts are separate from these targets.",
    ),
  );
  data.pace.forEach(({ d, target, net }) =>
    article.append(
      el(
        "p",
        "Day " +
          d +
          " · " +
          (data.startedAt ? cash(net) + " / " : "") +
          usd(target),
      ),
    ),
  );
  article.append(
    el(
      "p",
      "Owner bank goal · $6,000,000 USD at day 365. Bank balance unverified. These targets do not change the locked Finance limits.",
    ),
  );
};
$("#kit").onclick = () => {
  show("Mako Live / 01");
  article.append(
    el("h3", "Display · Lilita One"),
    el("div", data ? cash(data.gross - data.refunds) : "—", "hero"),
    el("p", "Inter 750 · Labels, ranks and controls"),
  );
  const cards = $("#left .cards").cloneNode(true);
  cards
    .querySelectorAll(".card>div>span")
    .forEach((n) => (n.textContent = n.dataset.n || "—"));
  article.append(cards, el("h3", "Colour tokens"));
  for (const name of [
    "paper",
    "ink",
    "muted",
    "line",
    "dot",
    "track",
    "blue",
    "butter",
    "lilac",
    "mint",
    "orange",
    "coral",
  ]) {
    const swatch = el("div", name, "swatch"),
      color = getComputedStyle(document.body).getPropertyValue("--" + name);
    swatch.style.background = color;
    swatch.style.color =
      name === "ink" || name === "muted" || name === "dot"
        ? "var(--paper)"
        : name === "paper" || color.trim() === "transparent"
          ? "var(--ink)"
          : "#101015";
    swatch.append(el("b", color));
    article.append(swatch);
  }
  article.append(
    el("h3", "Order motion"),
    el(
      "p",
      "2.5 s refresh · 600 ms spring roll · 1.25 s globe turn · 1.27 s paper flight. Drag or use ← →. Reduced motion centres instantly. City centres come from authorised payment evidence.",
    ),
  );
};

$("#pause").innerHTML = pause;
$("#pause").onclick = () => {
  stopped = !stopped;
  $("#pause").innerHTML = stopped ? play : pause;
  $("#pause").ariaLabel = stopped ? "Resume updates" : "Pause updates";
  document.body.classList.toggle("paused", stopped);
  status();
  if (!stopped) {
    resuming = true;
    refresh();
  }
};
document.fonts.ready.then(() => {
  earth = globe($("canvas"), [], quiet);
  refresh();
  setInterval(refresh, 2500);
  setInterval(status, 1000);
  setInterval(arrive, 120);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      resuming = true;
      queue = [];
    } else refresh();
  });
});
