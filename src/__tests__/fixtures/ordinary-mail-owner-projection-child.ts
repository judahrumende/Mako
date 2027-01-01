import { createDashboardServer } from "../../dashboard/server.js";

async function main() {
  const originalFetch = globalThis.fetch;
  const providerRequests: string[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") providerRequests.push(url.origin + url.pathname);
    return originalFetch(input, init);
  };
  const server = createDashboardServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing child dashboard address.");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/inbox/ordinary-mail`);
    const payload: unknown = await response.json();
    if (!response.ok) throw new Error(`Owner projection returned ${response.status}.`);
    process.send?.({ type: "projection", payload, providerRequests }, () => {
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
