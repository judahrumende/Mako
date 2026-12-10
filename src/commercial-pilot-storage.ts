import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { fleetDirectory } from "./fleet-paths.js";

export function openPilotLedger(): Database.Database {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "commercial-pilot.db");
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
      throw new Error("Commercial pilot ledger must be a private, dedicated file.");
    }
  } finally {
    fs.closeSync(fd);
  }
  return new Database(file, { fileMustExist: true });
}
