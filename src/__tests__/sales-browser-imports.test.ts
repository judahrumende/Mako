import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("resolves names and imports in every Sales browser module", () => {
  const directory = resolve("src/dashboard/public");
  const files = readdirSync(directory)
    .filter(name => /^workspace-sales.*\.js$/.test(name))
    .map(name => resolve(directory, name));
  const program = ts.createProgram(files, {
    allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  // Check missing names, modules and exports. Browser modules use dynamic DOM
  // data, so unrelated JavaScript type diagnostics are outside this check.
  const unresolved = new Set([2304, 2552, 18004, 2307, 2459, 2724, 2305]);
  const errors = files.flatMap(file => {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Missing source file ${file}`);
    return program.getSemanticDiagnostics(source).filter(d => unresolved.has(d.code)).map(d => {
      const position = source.getLineAndCharacterOfPosition(d.start ?? 0);
      return `${file}:${position.line + 1}:${position.character + 1} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
    });
  });
  expect(errors).toEqual([]);
}, 30000);
