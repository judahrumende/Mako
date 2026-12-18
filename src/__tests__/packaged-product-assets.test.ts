import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const run = promisify(execFile);

it("serves the product workflow stylesheet and complete browser module graph from a compiled dashboard", async () => {
  const directory = fs.mkdtempSync(path.join(process.cwd(), ".compiled-dashboard-test-"));
  try {
    await run(process.execPath, ["node_modules/typescript/bin/tsc", "--outDir", directory], { timeout: 120_000 });
    const script = `
      import { createDashboardServer } from ${JSON.stringify(path.join(directory, "dashboard/server.js"))};
      const server = createDashboardServer();
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const origin = "http://127.0.0.1:" + server.address().port;
      try {
        const page = await fetch(origin + "/product-workflows");
        const html = await page.text();
        if (page.status !== 200 || !html.includes("/product-workflows.css") || !html.includes("/product-workflows.js"))
          throw Error("Product workflow page unavailable: " + page.status);
        const visited = new Set();
        async function load(url, type) {
          if (visited.has(url.href)) return;
          visited.add(url.href);
          const response = await fetch(url);
          if (response.status !== 200 || !response.headers.get("content-type")?.includes(type))
            throw Error(url.pathname + " returned " + response.status);
          const body = await response.text();
          if (type === "javascript") {
            for (const match of body.matchAll(/(?:from\\s*|import\\s*)["'](\\.[^"']+)["']/g))
              await load(new URL(match[1], url), "javascript");
          }
        }
        await load(new URL("/product-workflows.css", origin), "text/css");
        await load(new URL("/product-workflows.js", origin), "javascript");
        console.log(JSON.stringify([...visited].map(url => new URL(url).pathname)));
      } finally { server.close(); server.closeAllConnections(); }
    `;
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], {
      timeout: 30_000, env: { ...process.env, ARCHIPELAGO_HOME: path.join(directory, "home") }
    });
    expect(stdout).toContain("/workspace-library.js");
    expect(stdout).toContain("/workspace-dom.js");
    expect(stdout).toContain("/workspace-ui.js");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 150_000);
