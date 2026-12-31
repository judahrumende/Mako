import fs from "node:fs";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";

export function fleetPaused(): boolean {
  return fs.existsSync(path.join(fleetDirectory(), "automation.paused"));
}

// Emergency lockdown is an Owner-root marker and remains distinct from the
// ordinary Autopilot pause. Treat any present or unreadable marker entry as
// locked, including a dangling symlink.
export function emergencyLockdownActive(): boolean {
  const fleet = fleetDirectory();
  const root = /\/businesses\/[a-f0-9]{64}$/.test(fleet) ? path.resolve(fleet, "../..") : fleet;
  try {
    fs.lstatSync(path.join(root, "emergency-lock.json"));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export function pauseFleet(paused: boolean): void {
  const directory = fleetDirectory();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const marker = path.join(directory, "automation.paused");
  if (paused) fs.closeSync(fs.openSync(marker, fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY, 0o600));
  else fs.rmSync(marker, { force: true });
}
