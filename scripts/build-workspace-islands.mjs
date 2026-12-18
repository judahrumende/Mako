import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkoutStyles, composerUtilities } from "../design-reference/library/checkout-styles.mjs";

const outdir = "src/dashboard/public";
// The compiled dashboard resolves its product controller relative to its module.
mkdirSync("dist/dashboard/public", { recursive: true });
copyFileSync("src/dashboard/public/product-workflows.js", "dist/dashboard/public/product-workflows.js");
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

for (const name of ["checkout", "composer", "delete", "background", "notices", "numbers", "command"]) {
  const entry = `scripts/workspace-${name}.tsx`;
  const { outputFiles } = await build({
    entryPoints: [entry],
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
  const utilities = name === "checkout" ? await checkoutStyles() :
    name === "composer" ? await composerUtilities() : "";
  writeFileSync(js.path, js.contents);
  writeFileSync(`${outdir}/workspace-${name}.css`, utilities + "\n" + css);
}
