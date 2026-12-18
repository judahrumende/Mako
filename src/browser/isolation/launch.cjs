const { chromium } = require("playwright");
const fs = require("node:fs");

(async () => {
  fs.mkdirSync("/tmp/home", { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext("/profile", {
    channel: "chromium",
    headless: true,
    chromiumSandbox: true,
    acceptDownloads: false,
    serviceWorkers: "block",
    viewport: { width: 960, height: 720 },
    proxy: { server: "http://127.0.0.1:9", bypass: "<-loopback>" },
    args: [
      "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222",
      "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--disable-features=WebRtcAllowInputVolumeAdjustment",
    ],
  });
  // Chromium reports whether its renderer sandbox actually initialized.
  const probe = await context.newPage();
  await probe.goto("chrome://sandbox");
  const report = await probe.locator("body").innerText();
  await probe.close();
  if (!/Seccomp-BPF sandbox\s+Yes/i.test(report) || !/Layer 1 Sandbox\s+Namespace/i.test(report)) {
    await context.close();
    throw new Error("Chromium renderer sandbox is unavailable.");
  }
  fs.writeFileSync("/tmp/ready", "ready", { mode: 0o600 });
  // A crashed host must not leave an indefinitely running container.
  const watchdog = setTimeout(() => { void context.close().finally(() => process.exit(0)); }, 630000);
  watchdog.unref();
  context.on("close", () => { clearTimeout(watchdog); process.exit(0); });
})().catch(error => { console.error(error.message); process.exit(1); });
