import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const MAX_BYTES = 24_000;

export class WorkspaceReadError extends Error {
  constructor(readonly reason: "missing" | "restricted" | "too-large", message: string) {
    super(message);
  }
}

export function validateWorkspacePath(name: string): string {
  if (name.length > 240 || name.includes("\\") || path.isAbsolute(name)) {
    throw new WorkspaceReadError("restricted", "Use a workspace-relative path.");
  }
  if (name !== "." && name.split("/").some(part => !/^[a-zA-Z0-9._ -]+$/.test(part) || part.startsWith("."))) {
    throw new WorkspaceReadError("restricted", "Invalid workspace path.");
  }
  return name;
}

export function openWorkspace(directory: string, maxReadBytes = MAX_BYTES) {
  if (!fs.lstatSync(directory).isDirectory()) {
    throw new WorkspaceReadError("restricted", "Workspace must be a real agent-owned directory.");
  }
  const root = fs.realpathSync(directory);

  function locate(name: string, missingLeaf = false): string {
    validateWorkspacePath(name);
    if (name === ".") return root;
    const parts = name.split("/");
    let target = root;
    for (const [index, part] of parts.entries()) {
      target = path.join(target, part);
      const info = fs.lstatSync(target, { throwIfNoEntry: false });
      const leaf = index === parts.length - 1;
      if (leaf && missingLeaf && !info) return target;
      if (!info) throw new WorkspaceReadError("missing", "Workspace item is missing.");
      if (!info.isDirectory() && (!leaf || !info.isFile() || info.nlink !== 1)) {
        throw new WorkspaceReadError("restricted", "Workspace paths may only use regular files and directories.");
      }
    }
    return target;
  }

  function entries(name: string, limit = 100): Array<{ name: string; directory: boolean }> {
    const dir = fs.opendirSync(locate(name));
    const entries: Array<{ name: string; directory: boolean }> = [];
    try {
      for (let entry = dir.readSync(); entry && entries.length < limit; entry = dir.readSync()) {
        if (!/^[a-zA-Z0-9._ -]+$/.test(entry.name) || entry.name.startsWith(".") ||
            (!entry.isDirectory() && !entry.isFile())) continue;
        const child = name === "." ? entry.name : `${name}/${entry.name}`;
        try {
          const info = fs.lstatSync(locate(child));
          if (info.isDirectory() || (info.isFile() && info.nlink === 1)) {
            entries.push({ name: entry.name, directory: info.isDirectory() });
          }
        } catch (error) {
          if (!(error instanceof WorkspaceReadError)) throw error;
        }
      }
    } finally {
      dir.closeSync();
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  function openFile(name: string): number {
    const fd = fs.openSync(locate(name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const info = fs.fstatSync(fd);
      const current = fs.lstatSync(locate(name));
      if (!info.isFile() || info.nlink !== 1 || current.dev !== info.dev || current.ino !== info.ino) {
        throw new WorkspaceReadError("restricted", "Expected a regular workspace file.");
      }
      return fd;
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }

  function readBytes(name: string): Buffer {
    const fd = openFile(name);
    try {
      if (fs.fstatSync(fd).size > maxReadBytes) throw new WorkspaceReadError("too-large", "Expected a small workspace file.");
      const buffer = Buffer.alloc(maxReadBytes + 1);
      const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
      if (size > maxReadBytes) throw new WorkspaceReadError("too-large", "Workspace file exceeds the read limit.");
      return buffer.subarray(0, size);
    } finally {
      fs.closeSync(fd);
    }
  }

  return {
    entries,
    readBytes,
    hasFile(name: string): boolean {
      try {
        fs.closeSync(openFile(name));
        return true;
      } catch { return false; }
    },
    download(name: string) {
      return fs.createReadStream(name, { fd: openFile(name), autoClose: true });
    },
    list(name: string): string {
      return JSON.stringify(entries(name).map(entry => entry.name).sort());
    },
    read(name: string): string {
      return readBytes(name).toString("utf8");
    },
    mkdir(name: string, beforeChange: () => void): string {
      const target = locate(name, true);
      const existing = fs.lstatSync(target, { throwIfNoEntry: false });
      if (existing?.isDirectory()) return "Directory already exists.";
      if (existing) throw new Error("Choose a directory path.");
      beforeChange();
      fs.mkdirSync(target, { mode: 0o700 });
      return "Directory created.";
    },
    writeBytes(name: string, content: Buffer, beforeChange: () => void): string {
      if (content.length > 1024 * 1024) throw new Error("Workspace file exceeds the write limit.");
      const target = locate(name, true);
      if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Choose a file path.");
      const temporary = path.join(path.dirname(target), `.write-${randomUUID()}`);
      beforeChange();
      try {
        fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
        fs.renameSync(temporary, target);
      } finally { fs.rmSync(temporary, { force: true }); }
      return `Saved ${name}`;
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
