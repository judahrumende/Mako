import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

// The standalone CLI uses the real browser and dispatcher. Replace only its
// public network transport with the same disposable site used by the test.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith("/browser/network.ts")) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8").split("export const publicTransport: BrowserTransport =")[0] + `
      export const publicTransport: BrowserTransport = async request => {
        if (request.method === "POST") await fetch(process.env.ARCHIPELAGO_FIXTURE_URL + "/browser-event", { method: "POST" });
        return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from(request.method === "POST"
          ? "<h1>Registration complete</h1>"
          : '<h1>Register</h1><form method="post" action="/register"><input name="name"><button>Register</button></form>') };
      };
    `;
    return { format: "module", shortCircuit: true, source: transformSync(source, { loader: "ts", format: "esm" }).code };
  },
});
