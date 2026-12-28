import type { CommandAccess } from "../conversations/command-visibility.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { chatGptStatus } from "../inference/chatgpt-session.js";
import { openAiStatus } from "../inference/openai-session.js";

export type RouteContext = CommandAccess & {
  response: ServerResponse; pathname: string; searchParams: URLSearchParams;
};
export type RouteHandler = (context: RouteContext) => Promise<void | false>;

const dashboardWriteGuards = new WeakMap<IncomingMessage, () => void>();

export function bindDashboardWriteGuard(request: IncomingMessage, guard: () => void): void {
  dashboardWriteGuards.set(request, guard);
}

export function localHost(request: IncomingMessage): boolean {
  return /^(?:127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? "");
}

export function localReadOrMutation(request: IncomingMessage): boolean {
  return localHost(request) && (request.method === "GET" || sameLocalOrigin(request));
}

export function send(
  response: ServerResponse,
  status: number,
  body: string | Buffer,
  contentType = "text/plain; charset=utf-8",
  styleNonce?: string,
  staticAsset = false,
): void {
  const styles = styleNonce ? `'self' 'nonce-${styleNonce}'` : "'self'";
  response.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": staticAsset ? "private, max-age=60, must-revalidate" : "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": `default-src 'self'; style-src ${styles}; script-src 'self'; img-src 'self' data: https://artificialanalysis.ai/img/logos/; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
  });
  response.end(body);
}

export function dashboardRunsEnabled(): boolean {
  return process.env.ARCHIPELAGO_ALLOW_PAID === "1" || Boolean(process.env.ARCHIPELAGO_FIXTURE_URL) ||
    chatGptStatus().connected || openAiStatus().connected;
}

export function sameLocalOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  const host = request.headers.host;
  if (typeof origin !== "string" || typeof host !== "string" ||
      !localHost(request)) return false;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && parsed.host === host &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  } catch {
    return false;
  }
}

export async function readJsonBody(request: IncomingMessage, limit = 32_768): Promise<unknown> {
  if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    throw new Error("Send the setup form as JSON.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw new Error("Setup request is too large.");
    chunks.push(buffer);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch {
    throw new Error("Setup request must contain valid JSON.");
  }
  dashboardWriteGuards.get(request)?.();
  return value;
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  send(response, status, JSON.stringify(body), "application/json; charset=utf-8");
}
