import { build } from "esbuild";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkoutStyles, checkoutStyleParts, composerUtilities } from "../design-reference/library/checkout-styles.mjs";

const outdir = "src/dashboard/public";
copyFileSync("design-reference/backgrounds/halftone-clouds.png", resolve(outdir, "halftone-clouds.png"));
const threeui = {
  name: "threeui-registered-source",
  setup(builder) {
    const shaders = resolve("design-reference/threeui/src/shaders");
    builder.onResolve({ filter: /\/ribbon-field\/RibbonFieldBackground\.js$/ }, () => ({
      path: resolve(shaders, "ribbon-field/RibbonFieldBackground.tsx"),
    }));
    builder.onResolve({ filter: /^@designcodeio\/threeui\/style\.css$/ }, () => ({
      path: resolve(shaders, "threeui.css"),
    }));
  },
};

const externalSonnerStyles = {
  name: "sonner-external-css",
  setup(builder) {
    builder.onLoad({ filter: /\/sonner\/dist\/index\.mjs$/ }, ({ path }) => {
      const source = readFileSync(path, "utf8");
      const contents = source.replace(/^__insertCSS\(.*\);?$/m, 'import "sonner/dist/styles.css";');
      if (contents === source) throw new Error("Check Sonner's stylesheet injection against dashboard CSP");
      return { contents };
    });
  },
};

for (const name of ["pay", "checkout", "composer", "delete", "background", "notices", "numbers", "command", "interactions"]) {
  const entry = `scripts/workspace-${name}.tsx`;
  const { outputFiles } = await build({
    entryPoints: [entry],
    // The isolated checkout dependencies may install their own React peer.
    // All islands must use the renderer's React instance.
    alias: { react: resolve("node_modules/react"), "react-dom": resolve("node_modules/react-dom") },
    plugins: name === "background" ? [threeui] : name === "notices" ? [externalSonnerStyles] : [],
    external: name === "background" ? ["./fonts/fragment-mono.woff2"] : [],
    outdir,
    tsconfig: "design-reference/library/react/checkout/tsconfig.json",
    bundle: true,
    format: "esm",
    jsx: "automatic",
    minify: true,
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const js = outputFiles.find(file => file.path.endsWith(".js"));
  const css = outputFiles.find(file => file.path.endsWith(".css"))?.text || "";
  const utilities = ["checkout", "pay"].includes(name) ? await checkoutStyles() :
    name === "composer" ? await composerUtilities() : "";
  const scoped = name === "pay" ? "@scope (.pay-root) {\n" + utilities.replace(":root, :host", ":scope") + "\n}" : utilities;
  writeFileSync(js.path, js.contents);
  if (name === "checkout") {
    const { host, utilities: checkoutUtilities } = await checkoutStyleParts();
    writeFileSync(`${outdir}/workspace-checkout-host.css`, host);
    writeFileSync(`${outdir}/workspace-checkout-utilities.css`, checkoutUtilities);
    writeFileSync(`${outdir}/workspace-checkout-island.css`, css);
    writeFileSync(`${outdir}/workspace-checkout.css`,
      '@import "./workspace-checkout-host.css";\n@import "./workspace-checkout-utilities.css";\n@import "./workspace-checkout-island.css";\n');
  } else writeFileSync(`${outdir}/workspace-${name}.css`, scoped + "\n" + css);
}

await build({
  entryPoints: ["scripts/mako-live/live.js"],
  outfile: outdir + "/mako-live/app.js",
  loader: { ".svg": "text", ".txt": "text" },
  jsx: "automatic", bundle: true, minify: true,
});

// Bundle the same pure catalogue that protects legacy admission. The optional server
// interpreter is unreachable from this entry and must never ship to the browser.
await build({
  entryPoints: ["src/conversations/command-routing.ts"],
  outfile: outdir + "/command-routing.js",
  bundle: true, format: "esm", minify: true, external: ["node:util"],
});
