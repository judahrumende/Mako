import http from "node:http";
import { requireOnline } from "../state/connectivity.js";
import https from "node:https";
import dns from "node:dns/promises";
import { isIPv4 } from "node:net";

const maxBytes = 150_000;
const maxExcerpt = 6_000;
const timeoutMs = 8_000;

export class PageAccessError extends Error {
  constructor(readonly status: "blocked" | "failed", detail: string) { super(detail); }
}

export function publicSourceUrl(raw: string): URL {
  const url = new URL(raw);
  if (raw.length > 1500 || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.port || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(url.hostname) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/i.test(url.hostname)) {
    throw new PageAccessError("blocked", "Destination is not an eligible public web address.");
  }
  url.hash = "";
  return url;
}

function publicIPv4(address: string) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113);
}

async function resolvePublicAddress(hostname: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const resolved = await Promise.race([
    dns.lookup(hostname, { family: 4, all: true }),
    new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  ]);
  if (!resolved.length || resolved.some(item => item.family !== 4 || !publicIPv4(item.address))) {
    throw new PageAccessError("blocked", "Destination did not resolve exclusively to public IPv4 addresses.");
  }
  return resolved[0].address;
}

type PageResponse = { kind: "redirect"; location: string } | { kind: "text"; excerpt: string };

function extractText(body: Buffer, mime: string) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  const visible = mime === "text/html" ? text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(head|script|style|template|noscript|svg)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[name.toLowerCase()] ?? " ")
    : text;
  return visible.replace(/[\x00-\x1f\x7f\s]+/g, " ").trim().slice(0, maxExcerpt);
}

function requestPage(url: URL, address: string, signal: AbortSignal): Promise<PageResponse> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(url, {
      method: "GET", agent: false, family: 4, signal,
      ...(url.protocol === "https:" ? { rejectUnauthorized: true } : {}),
      lookup: (_hostname, _options, callback) => callback(null, address, 4),
      headers: { Accept: "text/html, text/plain", "Accept-Encoding": "identity", "User-Agent": "Archipelago public research" },
    }, response => {
      const fail = (detail: string) => { reject(new PageAccessError("failed", detail)); response.destroy(); };
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && typeof response.headers.location === "string") {
        resolve({ kind: "redirect", location: response.headers.location });
        response.destroy();
        return;
      }
      if (status !== 200) return fail(`Website returned HTTP ${status}.`);
      const mime = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
      if (!mime || !["text/html", "text/plain"].includes(mime) ||
          (response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity")) {
        return fail("Website did not return supported text content.");
      }
      if (Number(response.headers["content-length"]) > maxBytes) return fail("Website response exceeded the size limit.");
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > maxBytes) return fail("Website response exceeded the size limit.");
        chunks.push(chunk);
      });
      response.on("aborted", () => fail("Website response was interrupted."));
      response.on("error", reject);
      response.on("end", () => {
        try {
          const excerpt = extractText(Buffer.concat(chunks), mime);
          if (!excerpt) return fail("Website returned no readable text.");
          resolve({ kind: "text", excerpt });
        } catch { fail("Website did not return readable UTF-8 text."); }
      });
    });
    request.on("error", reject);
    request.end();
  });
}

export async function readPublicPage(sourceUrl: string, permittedUrls: readonly string[], beforeRequest: () => void) {
  const parse = (raw: string) => {
    let url: URL;
    try { url = publicSourceUrl(raw); }
    catch { throw new PageAccessError("blocked", "Destination is not an eligible public web address."); }
    if (!permittedUrls.includes(url.href)) throw new PageAccessError("blocked", "Destination was not discovered by this job.");
    return url;
  };
  let url = parse(sourceUrl);
  const origin = url.origin;
  const visited = new Set<string>();
  const signal = AbortSignal.timeout(timeoutMs);
  while (true) {
    if (visited.has(url.href) || visited.size >= 3) throw new PageAccessError("blocked", "Website redirect limit reached.");
    visited.add(url.href);
    requireOnline();
    beforeRequest();
    const address = await resolvePublicAddress(url.hostname, signal);
    signal.throwIfAborted();
    requireOnline();
    beforeRequest();
    const response = await requestPage(url, address, signal);
    if (response.kind === "text") return { excerpt: response.excerpt, accessedUrl: url.href };
    let next: URL;
    try { next = new URL(response.location, url); }
    catch { throw new PageAccessError("blocked", "Website returned an invalid redirect."); }
    url = parse(next.href);
    if (url.origin !== origin) throw new PageAccessError("blocked", "Website redirected outside the original public site.");
  }
}
