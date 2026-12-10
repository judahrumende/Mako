import { privateRead, privateWrite } from "./chatgpt-session.js";
import { withProviderAccount } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";

export const OPENAI_MODEL = "gpt-6-luna";
export const openAiLimits = {
  monthlyLimitNanos: 10_000_000_000,
  maxRequestNanos: 20_000_000,
};

function connection(): { key: string; checkedAt: number } | undefined {
  const value = privateRead("openai-connection.json");
  if (!value) return undefined;
  const saved = JSON.parse(value);
  if (typeof saved.key !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(saved.key) ||
      !Number.isSafeInteger(saved.checkedAt)) throw new Error("Invalid OpenAI connection.");
  return saved;
}

export function openAiStatus() {
  try {
    const saved = connection();
    if (saved) return { connected: true, checkedAt: saved.checkedAt, model: OPENAI_MODEL };
  } catch {
    // Damaged or inaccessible credentials require reconnection.
  }
  return { connected: false, checkedAt: null, model: OPENAI_MODEL };
}

export function openAiKey(): string | undefined {
  return connection()?.key;
}

export async function saveOpenAiKey(candidate: string) {
  const key = candidate.trim();
  if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error("Enter a valid OpenAI API key.");
  const response = await fetch(`https://api.openai.com/v1/models/${OPENAI_MODEL}`, {
    headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("OpenAI could not verify access to GPT-6 Luna.");
  }
  const model = await response.json();
  if (model.id !== OPENAI_MODEL) throw new Error("OpenAI did not confirm GPT-6 Luna.");
  const saved = await withProviderAccount(fleetDirectory(), "write", async () => {
    privateWrite("openai-connection.json", JSON.stringify({ key, checkedAt: Date.now() }));
    return openAiStatus();
  });
  if (!saved) throw new Error("Wait for the current job to finish before changing the OpenAI connection.");
  return saved;
}
