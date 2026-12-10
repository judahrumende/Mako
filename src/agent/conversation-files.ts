import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { truncateToolResult } from "./context.js";
import { openWorkspace, validateWorkspacePath, WorkspaceReadError } from "./workspace.js";
import { beginFileOperation, finishFileOperation, hasConflictingOutput, type FileOperation } from "../state/conversation-files.js";
import type { InferenceToolDefinition } from "../types.js";

const descriptions = {
  list_files: "List files and directories in your workspace; use '.' for the root.",
  read_file: "Read a small text file in your workspace.",
  write_file: "Write or replace a text file in an existing workspace directory.",
  mkdir: "Create a directory within an existing workspace directory.",
} satisfies Record<FileOperation, string>;

export const fileToolDefinitions: InferenceToolDefinition[] = Object.entries(descriptions).map(([name, description]) => ({
  type: "function",
  function: { name, description, parameters: {
    type: "object", additionalProperties: false,
    required: name === "write_file" ? ["path", "content"] : ["path"],
    properties: { path: { type: "string" }, ...(name === "write_file" ? { content: { type: "string" } } : {}) },
  } },
}));

function isFileOperation(name: string): name is FileOperation {
  return Object.hasOwn(descriptions, name);
}

function parseInput(raw: string) {
  if (raw.length > 30_000) throw new Error("Tool arguments exceed the limit.");
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || !("path" in value) || typeof value.path !== "string") {
    throw new Error("Expected a workspace-relative path.");
  }
  return { path: validateWorkspacePath(value.path), content: "content" in value ? value.content : undefined };
}

type Options = {
  db: Database.Database;
  jobId: string;
  workspace: string;
  readOnlyFiles: readonly string[];
  beforeEffect: () => void;
  subagentId?: string;
  separateParentOutputs?: () => boolean;
};

export function conversationFileExecutor(options: Options) {
  const { db, jobId, beforeEffect } = options;
  const workspace = openWorkspace(options.workspace);
  return function execute(name: string, raw: string) {
    const operation = isFileOperation(name) ? name : "unavailable";
    let input: ReturnType<typeof parseInput> | undefined;
    try { input = parseInput(raw); } catch { /* Invalid and potentially sensitive input is not public evidence. */ }
    const id = beginFileOperation(db, jobId, operation, operation === "unavailable" ? null : input?.path ?? null, options.subagentId);
    const separateParentOutputs = options.separateParentOutputs?.() ?? false;
    if (input && (options.subagentId || separateParentOutputs) && (operation === "write_file" || operation === "mkdir") &&
        hasConflictingOutput(db, jobId, options.subagentId, input.path, separateParentOutputs)) {
      const reason = "Another actor owns this output path. Choose a separate workspace path.";
      finishFileOperation(db, id, "failed", reason);
      return reason;
    }
    let result: string, detail: string;
    let contentSha256: string | null = null;
    try {
      if (operation === "unavailable" || !input) throw new Error("Unavailable tool or invalid arguments.");
      const file = input.path;
      switch (operation) {
        case "list_files": {
          const entries = workspace.entries(file);
          result = JSON.stringify(entries);
          detail = `Listed ${entries.length} entries.`;
          break;
        }
        case "read_file": {
          result = workspace.read(file);
          detail = `Read ${Buffer.byteLength(result)} text bytes.`;
          break;
        }
        case "write_file": {
          if (options.readOnlyFiles.includes(file.toLowerCase())) throw new WorkspaceReadError("restricted", "Read-only input.");
          if (typeof input.content !== "string") throw new Error("Expected text content.");
          result = workspace.write(file, input.content, beforeEffect);
          contentSha256 = createHash("sha256").update(input.content, "utf8").digest("hex");
          detail = `Saved ${Buffer.byteLength(input.content)} bytes.`;
          break;
        }
        case "mkdir":
          result = detail = workspace.mkdir(file, beforeEffect);
          break;
      }
    } catch (error) {
      const reason = error instanceof WorkspaceReadError
        ? { missing: "Workspace item is missing.", restricted: "Workspace item is inaccessible.", "too-large": "Workspace item exceeds the size limit." }[error.reason]
        : operation === "unavailable" ? "Tool is not authorized for conversation file work."
        : "Operation failed. Check the workspace path and arguments.";
      finishFileOperation(db, id, "failed", reason);
      return reason;
    }
    finishFileOperation(db, id, "succeeded", detail, contentSha256);
    return truncateToolResult(result, 2_500);
  };
}
