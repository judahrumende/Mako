import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fleetDirectory } from "./fleet-paths.js";

export function privateRead(name: string, directory = fleetDirectory()): string | undefined {
  const file = path.join(directory, name);
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || info.size > 64_000) {
      throw new Error("Connection storage is not private.");
    }
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function privateWrite(name: string, value: string) {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.chatgpt-${randomUUID()}`);
  try {
    fs.writeFileSync(temporary, value, { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(temporary, path.join(directory, name));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
