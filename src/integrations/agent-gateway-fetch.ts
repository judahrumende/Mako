import dns from "node:dns/promises";
import https from "node:https";
import { isIPv4 } from "node:net";
import { requireOnline } from "../state/connectivity.js";

function publicIPv4(address: string) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}

// Pin the resolved public address and reject redirects to keep the bearer token at its configured origin.
export const agentGatewayFetch: typeof fetch = async (input, init) => {
  requireOnline();
  const url = new URL(String(input));
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/i.test(url.hostname)) {
    throw new Error("The mail gateway must be a public HTTPS service.");
  }
  const addresses = await dns.lookup(url.hostname, { family: 4, all: true });
  if (!addresses.length || addresses.some(item => !publicIPv4(item.address))) throw new Error("Mail gateway is not public.");
  const address = addresses[0].address;
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
  return new Promise<Response>((resolve, reject) => {
    const request = https.request(url, {
      method: init?.method ?? "GET", agent: false, family: 4, signal: init?.signal ?? undefined,
      headers,
      lookup: (_host, _options, callback) => callback(null, address, 4),
    }, response => {
      const chunks: Buffer[] = []; let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_000_000) { request.destroy(new Error("Mail response exceeds limit.")); return; }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode ?? 503 })));
    });
    request.on("error", reject); request.end(typeof init?.body === "string" ? init.body : undefined);
  });
};
