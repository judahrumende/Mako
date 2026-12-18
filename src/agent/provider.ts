import fs from "node:fs";
import path from "node:path";
import type { AgentConfig } from "../local-config.js";
import { readProviderCredential } from "../local-config.js";
import { type OpenRouterOptions } from "../inference/openrouter.js";
import { InferenceStop } from "../inference/client.js";

export function providerOptions(config: AgentConfig, directory?: string): Pick<OpenRouterOptions, "apiKey" | "transport" | "verifyCap"> {
  const fixture = process.env.ARCHIPELAGO_FIXTURE_URL;
  if (fixture) {
    const target = new URL(fixture);
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || !target.port ||
        target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
      throw new Error("Fixture URL must be an HTTP origin on 127.0.0.1 with an explicit port.");
    }
    return {
      apiKey: "local-fixture",
      transport: (input, init) => fetch(new URL(new URL(String(input)).pathname, target), { ...init, redirect: "error" }),
    };
  }
  if (process.env.ARCHIPELAGO_ALLOW_PAID !== "1") throw new InferenceStop("auth", "Paid inference is not enabled.");
  return { apiKey: readOpenRouterKey(config, directory), verifyCap: true };
}

export function openRouterKeySource(config: Pick<AgentConfig, "keyEnv">) {
  const setting = process.env[config.keyEnv];
  if (setting !== undefined) return { kind: "environment" as const, value: setting.trim() };
  const store = process.env.ARCHIPELAGO_SECRETS_DIR;
  const file = store && path.join(store, config.keyEnv);
  if (file && fs.existsSync(file)) return { kind: "external-file" as const, file };
  return { kind: "managed" as const };
}

export function readOpenRouterKey(config: AgentConfig, directory?: string): string | undefined {
  const source = openRouterKeySource(config);
  if (source.kind === "environment") return source.value;
  if (source.kind === "managed") {
    try {
      return directory ? readProviderCredential(directory, "openrouter") : undefined;
    } catch {
      throw new InferenceStop("auth", "Could not read the private key file for this agent.");
    }
  }
  try {
    const fd = fs.openSync(source.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() ||
          (info.mode & 0o077) !== 0 || info.size > 4096) throw new Error("Unsafe key file.");
      return fs.readFileSync(fd, "utf8").trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    throw new InferenceStop("auth", "Could not read the private key file for this agent.");
  }
}
