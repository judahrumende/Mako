import { chmodSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LaunchOptions } from "playwright";

const sb = (value: string) => JSON.stringify(value);
const shell = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

// Chromium's network is restricted to the caller's deny proxy, when present.
// Approved website requests are made by the Node transport outside this sandbox.
// Experimental only. Chromium currently fails to initialize its own sandbox under sandbox-exec on the tested Mac.
// Do not attach this candidate to the production launcher.
export function macBrowserIsolationCandidate(profile: string, executable: string, privateRoots: string[] = [], proxyPort?: number): LaunchOptions {
  if (process.platform !== "darwin") throw new Error("Browser OS isolation requires macOS.");
  if (proxyPort !== undefined && (!Number.isInteger(proxyPort) || proxyPort < 1024 || proxyPort > 65535)) {
    throw new Error("Invalid browser proxy port.");
  }
  profile = resolve(profile);
  const isolated = profile + ".sandbox";
  for (const directory of [profile, isolated, join(isolated, "tmp")]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw new Error("Invalid browser isolation directory.");
  }
  const binary = realpathSync(executable);
  const app = binary.indexOf(".app/");
  if (app < 0) throw new Error("Expected a Chromium application bundle.");
  const bundle = binary.slice(0, app + 4);
  const allowed = [realpathSync(profile), realpathSync(isolated), bundle];
  const exclusions = allowed.map(path => `(require-not (subpath ${sb(path)}))`).join(" ");
  const protectedRoots = ["/Users", "/Volumes", ...privateRoots.map(path => realpathSync(path))];
  const fileRules = protectedRoots.map(path =>
    `(deny file-read* file-write* (require-all (subpath ${sb(path)}) ${exclusions}))`).join("\n");
  const policy = `(version 1)
(allow default)
(deny network*)
${proxyPort === undefined ? "" : `(allow network-outbound (remote ip "127.0.0.1:${proxyPort}"))`}
(deny mach-lookup (global-name-regex #"^com\\.apple\\.pasteboard"))
${fileRules}
`;
  const policyPath = join(isolated, "browser.sb");
  const wrapper = join(isolated, "launch");
  writeFileSync(policyPath, policy, { mode: 0o600 });
  writeFileSync(wrapper, `#!/bin/sh\nexec /usr/bin/sandbox-exec -f ${shell(policyPath)} ${shell(binary)} "$@"\n`, { mode: 0o700 });
  chmodSync(wrapper, 0o700);
  return { executablePath: wrapper, env: {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: profile, TMPDIR: join(isolated, "tmp"),
    LANG: "en_US.UTF-8",
  }, chromiumSandbox: true };
}
