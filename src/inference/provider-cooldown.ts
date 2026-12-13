import Database from "better-sqlite3";
import path from "node:path";
import { fleetDirectory } from "../fleet-paths.js";
import { privateRead, privateWrite } from "../private-storage.js";
import type { ProviderId as Provider } from "../local-config.js";

function file(provider: Provider, id: string) {
  return provider === "openrouter" ? `cooldown-openrouter-${id}` : `cooldown-${provider}`;
}

export function cooldownUntil(provider: Provider, id: string) {
  const until = Number(privateRead(file(provider, id)) ?? 0);
  if (!Number.isSafeInteger(until) || until < 0) throw new Error("Invalid provider cooldown.");
  return until;
}

export function recordCooldown(provider: Provider, id: string, response: Response) {
  const now = Date.now();
  const retry = response.headers.get("Retry-After")?.trim() ?? "";
  const requested = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  const until = Number.isSafeInteger(requested) && requested > now ? requested : now + (provider === "chatgpt" ? 2000 : 30_000);
  const name = file(provider, id);
  const lock = new Database(path.join(fleetDirectory(), `${name}.lock.db`));
  try {
    lock.transaction(() => {
      if (until > cooldownUntil(provider, id)) privateWrite(name, String(until));
    }).immediate();
  } finally { lock.close(); }
}
