import { readFileSync } from "node:fs";
import { compile } from "tailwindcss";

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
export const composerClasses = [
  "flex", "flex-1", "min-w-0", "items-center", "justify-between", "flex-col", "gap-2", "gap-3",
];
const theme = read("../../node_modules/tailwindcss/theme.css");

export async function composerUtilities() {
  const tw = await compile(theme + "\n@tailwind utilities;");
  const scope = ":where(.mp-surface, .mp-trigger, .mp-surface *)";
  return tw.build(composerClasses)
    .replace(":root, :host", scope)
    .replace(/^\.([\w-]+) \{/gm, `${scope}.$1 {`);
}

export async function checkoutStyleParts() {
  const files = [
    "components/ContactlessPayment.tsx",
    "components/ReceiptPrinter.tsx",
    "CheckoutStatus.tsx",
    "Showcase.tsx",
    "components/public/Button.ts",
  ];
  const classes = files.flatMap(file =>
    Array.from(read("react/checkout/" + file).matchAll(/"([^"\n]+)"/g), m => m[1].split(/\s+/)).flat()
  );
  const texture = "data:image/svg+xml;base64," + Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch"/></filter><rect width="100%" height="100%" filter="url(#grain)"/></svg>',
  ).toString("base64");
  const tw = await compile(theme + read("react/checkout/theme.css") + "\n@tailwind utilities;");
  const utilities = tw.build([...classes, ...composerClasses])
    .replaceAll("/textures/plastic-noise.webp", texture)
    .replaceAll("/textures/receipt-paper.webp", texture);
  return { host: read("react/checkout/host.css"), utilities };
}

export async function checkoutStyles() {
  const { host, utilities } = await checkoutStyleParts();
  return host + "\n" + utilities;
}
