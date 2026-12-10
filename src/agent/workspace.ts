import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const MAX_BYTES = 24_000;

export function openWorkspace(directory: string, maxReadBytes = MAX_BYTES) {
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new Error("Workspace must be a real agent-owned directory.");
  }
  const root = fs.realpathSync(directory);

  function locate(name: string, missingLeaf = false): string {
    if (name.length > 240 || name.includes("\\") || path.isAbsolute(name)) throw new Error("Use a workspace-relative path.");
    if (name === ".") return root;
    const parts = name.split("/");
    let target = root;
    for (const [index, part] of parts.entries()) {
      if (!/^[a-zA-Z0-9._ -]+$/.test(part) || part.startsWith(".")) throw new Error("Invalid workspace path.");
      target = path.join(target, part);
      const info = fs.lstatSync(target, { throwIfNoEntry: false });
      const leaf = index === parts.length - 1;
      if (leaf && missingLeaf && !info) return target;
      if (!info || (!info.isDirectory() && (!leaf || !info.isFile() || info.nlink !== 1))) {
        throw new Error("Workspace paths may only use regular files and directories.");
      }
    }
    return target;
  }

  function entries(name: string): Array<{ name: string; directory: boolean }> {
      const dir = fs.opendirSync(locate(name));
      const entries: Array<{ name: string; directory: boolean }> = [];
      try {
        for (let entry = dir.readSync(); entry && entries.length < 100; entry = dir.readSync()) {
          if (/^[a-zA-Z0-9._ -]+$/.test(entry.name) && !entry.name.startsWith(".") &&
              (entry.isDirectory() || entry.isFile())) entries.push({ name: entry.name, directory: entry.isDirectory() });
        }
      } finally {
        dir.closeSync();
      }
      return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    entries,
    list(name: string): string {
      return JSON.stringify(entries(name).map(entry => entry.name).sort());
    },
    read(name: string): string {
      const fd = fs.openSync(locate(name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size > maxReadBytes) throw new Error("Expected a small workspace file.");
        const buffer = Buffer.alloc(maxReadBytes + 1);
        const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
        if (size > maxReadBytes) throw new Error("Workspace file exceeds the read limit.");
        return buffer.toString("utf8", 0, size);
      } finally {
        fs.closeSync(fd);
      }
    },
    write(name: string, content: string, beforeChange: () => void): string {
      if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("Workspace file exceeds the write limit.");
      const target = locate(name, true);
      if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Choose a file path.");
      const temporary = path.join(path.dirname(target), `.write-${randomUUID()}`);
      beforeChange();
      try {
        fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
        fs.renameSync(temporary, target);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return `Saved ${name}`;
    },
  };
}
