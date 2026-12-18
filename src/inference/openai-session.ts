import { privateRead, privateWrite } from "./chatgpt-session.js";
import { onlineFetch } from "../state/connectivity.js";
import { withProviderAccount } from "../dispatch-lock.js";
import { fleetDirectory } from "../fleet-paths.js";
import { accessRejected, connectionEvidence } from "../connection-evidence.js";
import { requireHostServiceIdentity } from "../host-service-identities.js";

export const OPENAI_MODEL = "gpt-6-luna";
export { openAiLimits } from "./approved-model-spending.js";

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

export async function checkSavedOpenAiKey() {
  const key = openAiKey();
  if (!key) throw new Error("No saved OpenAI key.");
  const evidence = connectionEvidence("openai", key);
  let outcome: "verified" | "rejected" | "unavailable" = "unavailable";
  try {
    const response = await onlineFetch(`https://api.openai.com/v1/models/${OPENAI_MODEL}`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      if (accessRejected(response.status)) outcome = "rejected";
      await response.body?.cancel();
      throw new Error("OpenAI could not verify access to GPT-6 Luna.");
    }
    if ((await response.json()).id !== OPENAI_MODEL) throw new Error("OpenAI did not confirm GPT-6 Luna.");
    outcome = "verified";
  } finally {
    const recorded = await withProviderAccount(fleetDirectory(), "write", async () => {
      if (openAiKey() !== key) return false;
      evidence.record(outcome);
      return true;
    });
    if (!recorded) throw new Error("The saved connection changed or is busy. Check it again.");
  }
  return openAiStatus();
}

export async function saveOpenAiKey(candidate: string) {
  const key = candidate.trim();
  requireHostServiceIdentity("openai", key);
  if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw new Error("Enter a valid OpenAI API key.");
  const evidence = connectionEvidence("openai", key);
  let rejected = false;
  try {
    const response = await onlineFetch(`https://api.openai.com/v1/models/${OPENAI_MODEL}`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      rejected = accessRejected(response.status);
      await response.body?.cancel();
      throw new Error("OpenAI could not verify access to GPT-6 Luna.");
    }
    const model = await response.json();
    if (model.id !== OPENAI_MODEL) throw new Error("OpenAI did not confirm GPT-6 Luna.");
  } catch (error) {
    if (openAiKey() === key) evidence.record(rejected ? "rejected" : "unavailable");
    throw error;
  }
  const saved = await withProviderAccount(fleetDirectory(), "write", async () => {
    privateWrite("openai-connection.json", JSON.stringify({ key, checkedAt: Date.now() }));
    evidence.record("verified");
    return openAiStatus();
  });
  if (!saved) throw new Error("Wait for the current job to finish before changing the OpenAI connection.");
  return saved;
}
