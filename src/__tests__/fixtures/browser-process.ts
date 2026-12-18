import { browserForJob, closeBrowserForJob, performBrowserAction, readBrowserView } from "../../browser/agent-browser.js";

let scope = { agentId: "alpha", jobId: "separate-process" };
const url = "https://catalogue.example.com/list";
if (process.argv[2] === "dashboard") {
  const { createDashboardServer } = await import("../../dashboard/server.js");
  const server = createDashboardServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") process.send?.({ port: address.port });
  });
  process.on("message", () => server.close(() => process.exit()));
} else {
  const transport = async (request: { url: string }) => ({
    status: 200, headers: { "content-type": "text/html" },
    body: Buffer.from(request.url.endsWith("/private")
      ? '<h1>Private</h1><input type="password" value="fixture-secret">'
      : '<button style="position:fixed;inset:0;width:100%;height:100%" onclick="this.textContent=123">Compare</button>'),
  });
  await browserForJob(scope, url, () => {}, transport);
  await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
  process.send?.({ ready: true });
  process.on("message", async message => {
    if (message === "inspect") {
      const result = await performBrowserAction(scope, url, () => {}, { action: "inspect" });
      process.send?.({ result });
    } else if (message === "sensitive") {
      const result = await performBrowserAction(scope, url, () => {}, { action: "navigate", url: "https://catalogue.example.com/private" });
      process.send?.({ result });
    } else if (message === "replace") {
      await closeBrowserForJob(scope);
      scope = { ...scope, jobId: "replacement-job" };
      await browserForJob(scope, url, () => {}, transport);
      await performBrowserAction(scope, url, () => {}, { action: "navigate", url });
      process.send?.({ ready: true });
    } else if (message === "state") {
      process.send?.({ view: readBrowserView(scope.agentId) });
    } else if (message === "close") {
      await closeBrowserForJob(scope);
      process.exit();
    }
  });
}
