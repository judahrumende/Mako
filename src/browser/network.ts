import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import http from "node:http";
import https from "node:https";

export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number) as [number, number, number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 || b === 2 || b === 88 && c === 99) ||
      a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
  }
  // Conservatively allow only global unicast, excluding documentation and transition ranges.
  return isIP(address) === 6 && /^[23][0-9a-f]{3}:/i.test(address) &&
    !/^(?:2001:(?:0:|db8:|10:|20:)|2002:|3fff:)/i.test(address);
}

export function publicBrowserUrl(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.port && !["80", "443"].includes(url.port) || host === "localhost" ||
      host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") ||
      (isIP(host) && !publicAddress(host)) || !host.includes(".") && !isIP(host)) {
    throw new Error("Only public HTTP and HTTPS sites are available.");
  }
  url.hash = "";
  return url;
}

export type BrowserRequest = { url: string; method: string; headers: Record<string, string>; body?: Buffer };
export type BrowserResponse = { status: number; headers: Record<string, string>; body: Buffer };
export type BrowserTransport = (request: BrowserRequest) => Promise<BrowserResponse>;

export const publicTransport: BrowserTransport = async request => {
  const url = publicBrowserUrl(request.url);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(entry => !publicAddress(entry.address))) throw new Error("Non-public DNS result.");
  // Pin one validated address, including its family. Without a family Node 22
  // asks lookup for an array and rejects the single-address callback.
  const address = addresses.find(entry => entry.family === 4) ?? addresses[0]!;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (!["host", "connection", "proxy-authorization", "proxy-connection", "transfer-encoding", "upgrade", "accept-encoding"].includes(name.toLowerCase())) headers[name] = value;
  }
  headers["accept-encoding"] = "identity";
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(url, {
      method: request.method, headers, agent: false, family: address.family,
      lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      timeout: 20_000,
    }, res => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 12 * 1024 * 1024) { req.destroy(new Error("Response exceeds limit.")); return; }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        const result: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined && !["connection", "transfer-encoding", "content-encoding"].includes(name)) {
            // Playwright accepts a single header value. Preserve separate cookies with newline.
            result[name] = Array.isArray(value) ? value.join("\n") : value;
          }
        }
        resolve({ status: res.statusCode ?? 502, headers: result, body: Buffer.concat(chunks) });
      });
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    if (request.body) req.write(request.body);
    req.end();
  });
};
