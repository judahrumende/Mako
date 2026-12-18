import { writeFile } from "node:fs/promises";

// Playwright 1.58.2's WebKit screenshot preparation inserts an inline
// "body {}" stylesheet to synchronize animations, even with animations allowed.
// Capture the viewport through the same WebKit snapshot delegate directly.
// Cloud fixtures use reduced motion and await fonts before capture.
export async function captureCloudScreenshot(page, options = {}) {
  if (page.context().browser().browserType().name() !== "webkit") {
    return page.screenshot({ ...options, animations: "disabled" });
  }
  const impl = page._connection.toImpl(page);
  if (!impl?.delegate?.takeScreenshot || !page.viewportSize()) {
    throw new Error("WebKit viewport capture requires local Playwright with a fixed viewport.");
  }
  const { width, height } = page.viewportSize();
  const format = options.type ?? (/\.jpe?g$/i.test(options.path ?? "") ? "jpeg" : "png");
  const progress = { race: promise => promise };
  const buffer = await impl.delegate.takeScreenshot(
    progress, format, undefined, { x: 0, y: 0, width, height },
    format === "jpeg" ? options.quality ?? 85 : undefined, true, "device",
  );
  if (options.path) await writeFile(options.path, buffer);
  return buffer;
}
