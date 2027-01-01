import { createServer } from "node:http";

const nonLocalFetchAttempts: string[] = [];
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) {
    nonLocalFetchAttempts.push(url.origin + url.pathname);
    throw new Error("External networking is disabled in the Owner projection child test.");
  }
  return nativeFetch(input, init);
};

async function main() {
  let externalNetworkBlocked = false;
  try {
    await fetch("https://owner-projection-network-guard.invalid/probe");
  } catch {
    externalNetworkBlocked = true;
  }
  if (!externalNetworkBlocked) throw new Error("Owner projection child allowed external fetch.");
  // Mount the real dashboard decision route in this fresh process without
  // starting dashboard runtime, whose scheduled background work is unrelated
  // to a read-only projection and may contact external services.
  const { decisionRoutes } = await import("../../dashboard/command-decision-routes.js");
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
    void decisionRoutes({ request, response, pathname: url.pathname, searchParams: url.searchParams })
      .then(handled => {
        if (handled === false && !response.writableEnded) {
          response.writeHead(404);
          response.end();
        }
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing child dashboard address.");
  try {
    const response = await nativeFetch(`http://127.0.0.1:${address.port}/api/inbox/ordinary-mail`);
    const payload: unknown = await response.json();
    if (!response.ok) throw new Error(`Owner projection returned ${response.status}.`);
    process.send?.({ type: "projection", payload, externalNetworkBlocked, deniedNonLocalFetches: nonLocalFetchAttempts }, () => {
      server.close(() => process.disconnect());
      server.closeAllConnections();
    });
  } catch (error) {
    server.close(() => process.disconnect());
    server.closeAllConnections();
    throw error;
  }
}

void main().catch(error => {
  process.send?.({ type: "error", error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
