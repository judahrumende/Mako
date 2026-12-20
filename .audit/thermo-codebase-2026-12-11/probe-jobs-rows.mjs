import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const origin = "http://127.0.0.1:4174";
const moduleNames = new Set([
  "workspace-pages.js", "workspace-ui.js", "job-export.js", "workspace-run-activity.js",
]);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/jobs") {
      return route.fulfill({ contentType: "text/html", body: '<main id="workspace-view"></main>' });
    }
    const name = url.pathname.slice(1);
    if (!moduleNames.has(name)) return route.abort();
    let body = await readFile(new URL(`../../src/dashboard/public/${name}`, import.meta.url), "utf8");
    if (name === "workspace-pages.js") {
      // Expose the real row functions while suppressing the unrelated page bootstrap.
      if (!/void load\(\);\s*$/.test(body)) throw new Error("Page entry point changed");
      body = body.replace(/void load\(\);\s*$/, "export { jobRow, updateRows };");
    }
    return route.fulfill({ contentType: "text/javascript", body });
  });
  await page.goto(`${origin}/jobs`);
  const counts = await page.evaluate(async () => {
    const { jobRow, updateRows } = await import("/workspace-pages.js");
    const records = ["First", "Second"].map((title, index) => ({
      id: `job-${index}`, agentId: "chief-of-staff", conversationId: "same-chat",
      title, agentName: "Chief", state: "succeeded",
    }));
    const root = document.querySelector("main");
    return Array.from({ length: 4 }, () => {
      updateRows(root, records.map(jobRow), "");
      return root.querySelector(".ws-list").children.length;
    });
  });
  console.log(JSON.stringify({ expected: [2, 2, 2, 2], actual: counts }));
} finally {
  await browser.close();
}
