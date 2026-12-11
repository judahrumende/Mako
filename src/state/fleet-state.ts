import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";

export function fleetPaused(): boolean {
  return fs.existsSync(path.join(fleetDirectory(), "automation.paused"));
}

export function pauseFleet(paused: boolean): void {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const marker = path.join(directory, "automation.paused");
  if (paused) fs.closeSync(fs.openSync(marker, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  else fs.rmSync(marker, { force: true });
}
