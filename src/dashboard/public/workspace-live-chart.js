import { disclosure, table } from "./workspace-library.js";
import { aud, el } from "./workspace-ui.js";

export const money = (value, missing = "Unavailable") => value == null ? missing : aud(value);
export const percent = value => value == null ? "Percentage unavailable"
  : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

export function svg(tag, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

export function extent(series, field, baseline) {
  let low = baseline;
  let high = baseline;
  for (const points of series) {
    for (const point of points) {
      if (point[field] == null) continue;
      low = Math.min(low, point[field]);
      high = Math.max(high, point[field]);
    }
  }
  return { low, high };
}

export function steps(points, field, x, y, baseline) {
  const paths = [];
  let line = baseline == null ? "" : `M0 ${y(baseline)}`;
  let left = 0;
  for (const [index, point] of points.entries()) {
    if (point[field] == null) continue;
    const right = x(point.at);
    if (!line) left = right;
    line += line ? `H${right}V${y(point[field])}` : `M${left} ${y(point[field])}`;
    if (points[index + 1]?.[field] == null) {
      paths.push({ line, left });
      line = "";
    }
  }
  return paths;
}

const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

export function chartValues() {
  const body = el("div", "live-values");
  const panel = disclosure("View values", body);
  function update(name, lines, field, format) {
    function render() {
      if (!panel.open) return;
      const focused = body.contains(document.activeElement);
      const rows = lines.flatMap(({ name, series }) => series.map(point =>
        [timestamp.format(point.at), name, format(point[field])]));
      const scroller = table(["Confirmation time", "Series", "Value"], rows, name);
      const { scrollLeft, scrollTop } = body.firstElementChild ?? {};
      body.replaceChildren(scroller);
      scroller.scrollTo(scrollLeft ?? 0, scrollTop ?? 0);
      if (focused) scroller.focus({ preventScroll: true });
    }
    panel.ontoggle = render;
    render();
  }
  return { panel, update };
}
