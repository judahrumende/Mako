import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, linkSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openWorkspace } from "../agent/workspace.js";

it("constrains file tools to the selected workspace and marks effects before a write", () => {
  const base = mkdtempSync(path.join(tmpdir(), "archipelago-workspace-"));
  try {
    const root = path.join(base, "workspace");
    const secret = path.join(base, "private.txt");
    mkdirSync(root);
    writeFileSync(secret, "outside");
    symlinkSync(secret, path.join(root, "symlink.txt"));
    symlinkSync(base, path.join(root, "alias"));
    linkSync(secret, path.join(root, "hardlink.txt"));
    const workspace = openWorkspace(root);
    const effect = vi.fn();
    for (const name of ["../private.txt", secret, "symlink.txt", "alias/private.txt", "hardlink.txt"]) {
      expect(workspace.hasFile(name)).toBe(false);
      expect(() => workspace.read(name)).toThrow();
      expect(() => workspace.write(name, "changed", effect)).toThrow();
    }
    expect(effect).not.toHaveBeenCalled();
    workspace.write("local.txt", "local", effect);
    expect(effect).toHaveBeenCalledTimes(1);
    expect(workspace.read("local.txt")).toBe("local");
    expect(workspace.hasFile("local.txt")).toBe(true);
    expect(readFileSync(secret, "utf8")).toBe("outside");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
