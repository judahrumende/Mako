import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// Run from the repository root. Include tracked and untracked working-tree files.
const files = [...new Set(execFileSync("git", [
  "ls-files", "-z", "-c", "-o", "--exclude-standard", "--",
  "src", "packages", "scripts", ".github", "Start Archipelago.command",
  "Setup Help.html", "package.json", "tsconfig.json", "vitest.config.ts",
  "pnpm-workspace.yaml", "design-reference/archipelago-design-system",
]).toString().split("\0").filter(Boolean))].sort();

const generated = new Set([
  "src/dashboard/public/chief-forecast-visual.js",
  "src/dashboard/public/chief-forecast-visual.css",
  "src/dashboard/public/job-walkthrough.js",
  "src/dashboard/public/job-walkthrough.css",
  "src/dashboard/public/onlinepay-walkthrough.js",
  "src/dashboard/public/onlinepay-walkthrough.css",
]);
const sourcePattern = /\.(tsx?|[cm]?js|css|html|sh|command|ya?ml)$/;
const rows = [];
const texts = new Map();
for (const file of files) {
  if (!sourcePattern.test(file) || /(^|\/)(node_modules|dist)\//.test(file)) continue;
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  const lines = content.match(/\n/g)?.length ?? 0;
  const category = generated.has(file) ? "generated" :
    file.startsWith("design-reference/") ? "reference-kit" :
    file.startsWith("src/__tests__/") ? "tests" :
    file.startsWith("src/dashboard/public/") ? "browser" :
    file.startsWith("src/") ? "runtime" : "entrypoints-tooling";
  rows.push({
    file, category, lines: lines + Number(content.length > 0 && !content.endsWith("\n")),
    sha256: createHash("sha256").update(content).digest("hex"),
  });
  if (!["generated", "reference-kit", "tests"].includes(category) && /\.[cm]?[jt]sx?$/.test(file)) {
    texts.set(file, content);
  }
}

const edges = new Map();
const staticEdges = new Map();
const incoming = new Map([...texts.keys()].map(file => [file, []]));
function resolve(file, specifier) {
  if (!specifier.startsWith(".")) return;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"),
    `${base}.ts`, `${base}.js`, `${base}/index.ts`].find(candidate => texts.has(candidate));
}
for (const [file, content] of texts) {
  const ast = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const dependencies = new Set();
  const staticDependencies = new Set();
  function visit(node) {
    const importClause = ts.isImportDeclaration(node) ? node.importClause : undefined;
    const typeOnlyImports = importClause?.isTypeOnly || (
      !importClause?.name && importClause?.namedBindings &&
      ts.isNamedImports(importClause.namedBindings) &&
      importClause.namedBindings.elements.length > 0 &&
      importClause.namedBindings.elements.every(element => element.isTypeOnly)
    );
    const typeOnlyExports = ts.isExportDeclaration(node) && (
      node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 &&
        node.exportClause.elements.every(element => element.isTypeOnly))
    );
    if ((ts.isImportDeclaration(node) && !typeOnlyImports) ||
      (ts.isExportDeclaration(node) && !typeOnlyExports)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const resolved = resolve(file, node.moduleSpecifier.text);
        if (resolved) {
          dependencies.add(resolved);
          staticDependencies.add(resolved);
        }
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      const resolved = resolve(file, node.arguments[0].text);
      if (resolved) dependencies.add(resolved);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  edges.set(file, [...dependencies].sort());
  staticEdges.set(file, [...staticDependencies].sort());
  for (const dependency of dependencies) incoming.get(dependency).push(file);
}

function connectedCycles(graph) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const active = new Set();
  const cycles = [];
  function visitComponent(file) {
    index.set(file, index.size);
    low.set(file, index.get(file));
    stack.push(file);
    active.add(file);
    for (const dependency of graph.get(file)) {
      if (!index.has(dependency)) {
        visitComponent(dependency);
        low.set(file, Math.min(low.get(file), low.get(dependency)));
      } else if (active.has(dependency)) {
        low.set(file, Math.min(low.get(file), index.get(dependency)));
      }
    }
    if (low.get(file) !== index.get(file)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1 || graph.get(file).includes(file)) cycles.push(component.sort());
  }
  for (const file of graph.keys()) {
    if (!index.has(file)) visitComponent(file);
  }
  return cycles;
}

const categories = {};
for (const { category, lines } of rows) {
  categories[category] ??= { files: 0, lines: 0 };
  categories[category].files++;
  categories[category].lines += lines;
}
const ranked = (map, name) => [...map].map(([file, values]) => ({ file, [name]: values.length }))
  .sort((a, b) => b[name] - a[name] || a.file.localeCompare(b.file)).slice(0, 15);

console.log(JSON.stringify({
  head: execFileSync("git", ["rev-parse", "HEAD"]).toString().trim(),
  categories,
  largest: rows.filter(row => row.category !== "generated" && row.lines >= 1000)
    .map(({ file, category, lines }) => ({ file, category, lines })).sort((a, b) => b.lines - a.lines),
  graph: {
    files: texts.size, edges: [...edges.values()].reduce((sum, values) => sum + values.length, 0),
    cycles: connectedCycles(edges), staticCycles: connectedCycles(staticEdges),
    fanIn: ranked(incoming, "importers"), fanOut: ranked(edges, "imports"),
    runtimeToDashboard: [...edges].filter(([file]) => /src\/(agent|inference|state)\//.test(file))
      .flatMap(([file, dependencies]) => dependencies.filter(dep => dep.startsWith("src/dashboard/"))
        .map(dependency => [file, dependency])),
  },
  files: rows,
}, null, 2));
