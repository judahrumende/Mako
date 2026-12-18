import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Locator } from "playwright";
import type { BrowserAction, Session } from "./agent-browser.js";
import type { BrowserScope } from "./records.js";
import { openWorkspace } from "../agent/workspace.js";
import { beginFileOperation, finishFileOperation, currentFileWrite } from "../state/conversation-files.js";
import { publicBrowserUrl } from "./network.js";

export type BrowserFiles = { db: Database.Database; conversationId?: string; workspace: string;
  readOnlyFiles: readonly string[]; writtenFiles?: Set<string>; beforeEffect?: () => void };

export async function transferBrowserFile({ scope, raw, session, target, files, allowed, active }: {
  scope: BrowserScope; raw: BrowserAction; session: Session; target: () => Locator;
  files?: BrowserFiles; allowed: ReadonlySet<string>; active: () => void;
}) {
  if (raw.action === "upload") {
    if (!files || !raw.path) throw new Error("File provenance is required.");
    const bytes = openWorkspace(files.workspace, 1024 * 1024).readBytes(raw.path);
    const proof = files.conversationId ? currentFileWrite(files.db, { ...scope, conversationId: files.conversationId, path: raw.path }) : undefined;
    if (!files.readOnlyFiles.includes(raw.path.toLowerCase()) && !files.writtenFiles?.has(raw.path) &&
      !(proof?.status === "recorded" && proof.digest === createHash("sha256").update(bytes).digest("hex"))) throw new Error("File provenance is required.");
    files.beforeEffect?.();
    await target().setInputFiles({ name: raw.path.split("/").at(-1)!, mimeType: "application/octet-stream", buffer: bytes });
  } else if (raw.action === "download") {
    if (!files || !raw.url || !raw.path || files.readOnlyFiles.includes(raw.path.toLowerCase())) throw new Error("A scoped output path is required.");
    const url = publicBrowserUrl(raw.url);
    if (url.search || !allowed.has(url.origin) || /(?:^|\/)(?:pay|payment|checkout|purchase|billing|transfer|send|mail|orders?|subscribe|delete|unsubscribe)(?:\/|$)/i.test(url.pathname)) {
      throw new Error("Download is outside the approved site.");
    }
    const cookies = await session.context.cookies(url.href);
    const headers: Record<string, string> = cookies.length ? { cookie: cookies.map(cookie => cookie.name + "=" + cookie.value).join("; ") } : {};
    const response = await session.transport({ url: url.href, method: "GET", headers });
    const mime = (response.headers["content-type"] ?? "").split(";")[0]!.toLowerCase();
    if (response.status !== 200 || response.body.length > 1024 * 1024 ||
      !["text/plain","text/csv","application/pdf","application/json"].includes(mime)) throw new Error("Download type or size is not supported.");
    if (mime === "application/pdf" && response.body.subarray(0, 5).toString() !== "%PDF-") throw new Error("Invalid PDF.");
    if (mime.startsWith("text/") || mime === "application/json") {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(response.body);
      if (content.includes("\0")) throw new Error("Invalid text download.");
      if (mime === "application/json") JSON.parse(content);
    }
    const workspace = openWorkspace(files.workspace);
    const operation = files.conversationId ? beginFileOperation(files.db, scope.jobId, "write_file", raw.path) : undefined;
    try {
      workspace.writeBytes(raw.path, response.body, files.beforeEffect ?? active);
      if (operation !== undefined) finishFileOperation(files.db, operation, "succeeded", "Browser download", createHash("sha256").update(response.body).digest("hex"));
      files.writtenFiles?.add(raw.path);
    } catch (error) {
      if (operation !== undefined) finishFileOperation(files.db, operation, "failed", "Browser download failed");
      throw error;
    }
  }
}
