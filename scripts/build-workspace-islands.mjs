import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkoutStyles, composerUtilities } from "../design-reference/library/checkout-styles.mjs";

const outdir = "src/dashboard/public";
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

for (const name of ["checkout", "composer", "delete", "background", "command"]) {
  const entry = `scripts/workspace-${name}.tsx`;
  const { outputFiles } = await build({
    entryPoints: [entry],
    plugins: name === "background" ? [threeui] : [],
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
