import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

// Keep the Chromium subprocess environment independent of the dashboard.
// This limits inherited secrets and browser scratch files. It does not enforce
// an OS filesystem boundary. Chromium's own sandbox must remain enabled.
export function macBrowserEnvironment(profile: string): Record<string, string> {
  const root = resolve(profile) + ".runtime";
  const home = join(root, "home");
  const temporary = join(root, "tmp");
  for (const directory of [root, home, temporary]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw new Error("Invalid browser runtime directory.");
    chmodSync(directory, 0o700);
  }
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: home,
    TMPDIR: temporary,
    LANG: "en_US.UTF-8",
  };
}
