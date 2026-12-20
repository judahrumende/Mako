import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { createDatabase } from "./state/database.js";
import { JobStore } from "./state/jobs.js";
import { agentDirectory, fleetDirectory, isAgentId } from "./fleet-paths.js";
import { parseBusinessAssignment, type BusinessAssignment } from "./business-playbook.js";
import { approvedModelSpending, openAiLimits } from "./inference/approved-model-spending.js";

export { agentDirectory, fleetDirectory, legacyDirectory } from "./fleet-paths.js";

export interface AgentConfig {
  name: string;
  avatar?: string;
  chiefProfile?: { avatar: string; description: string; preference: string };
  proposalJobId?: string;
  createdAt?: number;
  instructions: string;
  keyEnv: string;
  providerChain: ProviderId[];
  dailyLimitNanos: number;
  lifetimeLimitNanos: number;
  monthlyLimitNanos?: number;
  maxTurns: number;
  maxJobTokens: number;
  maxJobMs: number;
  maxJobRetries: number;
  unattended?: false | { maxRequestNanos: number };
  businessAssignment?: BusinessAssignment;
}

export type ProviderId = "openrouter" | "chatgpt" | "openai";

type ProviderConfiguration =
  | { providerMode: "openrouter"; providerChain: ["openrouter"]; monthlyLimitNanos?: never }
  | { providerMode: "chatgpt"; providerChain: ["chatgpt"]; monthlyLimitNanos?: never }
  | { providerMode: "openai"; providerChain: ["chatgpt", "openai"]; monthlyLimitNanos: number };

export type LoadedAgentConfig = Omit<AgentConfig, "providerChain" | "monthlyLimitNanos"> & ProviderConfiguration;

export function canRunUnattended(config: LoadedAgentConfig): boolean {
  return approvedModelSpending(config).monetary?.automatic ?? false;
}

export interface NewAgentInput {
  id: string;
  name: string;
  instructions: string;
  openRouterKey?: string;
  provider?: ProviderId;
  businessAssignment?: BusinessAssignment;
  proposalJobId?: string;
}

const jobDefaults = { maxJobTokens: 120_000, maxJobMs: 300_000, maxJobRetries: 2 };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a configuration object.");
  return value as Record<string, unknown>;
}

function integer(value: unknown, field: string, max: number, min = 1): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${field}.`);
  }
  return value;
}

export function loadAgent(directory: string): LoadedAgentConfig {
  if (!fs.lstatSync(directory).isDirectory()) throw new Error("Agent directory must be a real directory.");
  const data = record(JSON.parse(fs.readFileSync(path.join(directory, "agent.json"), "utf8")));
  if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 120 ||
      typeof data.instructions !== "string" || data.instructions.length > 8_000 ||
      typeof data.keyEnv !== "string" || !/^ARCHIPELAGO_KEY_[A-Z0-9_]+$/.test(data.keyEnv)) {
    throw new Error("Invalid agent name, instructions, or key environment variable.");
  }
  const configuredLifetime = integer(data.lifetimeLimitNanos, "lifetime limit", 1_000_000_000_000);
  const businessAssignment = data.businessAssignment === undefined ? undefined : parseBusinessAssignment(data.businessAssignment);
  const lifetimeLimitNanos = businessAssignment && businessAssignment.workerCapUsdCents > 0
    ? Math.min(configuredLifetime, businessAssignment.workerCapUsdCents * 10_000_000)
    : configuredLifetime;
  const configuredDailyLimitNanos = integer(data.dailyLimitNanos, "daily limit", configuredLifetime);
  const savedChain = data.providerChain ?? ["openrouter"];
  if (!Array.isArray(savedChain) || savedChain.length === 0 ||
      savedChain.some(provider => typeof provider !== "string")) {
    throw new Error("Invalid provider chain.");
  }
  const wasOpenRouter = savedChain.length === 1 && savedChain[0] === "openrouter";
  const isChatGpt = savedChain.length === 1 && savedChain[0] === "chatgpt";
  const isOpenAi = savedChain.length === 2 && savedChain.includes("openai") && savedChain.includes("chatgpt");
  if (businessAssignment && !isOpenAi && (businessAssignment.workerCapUsdCents === 0) !== isChatGpt) throw new Error("The worker provider does not match the approved business plan.");
  if (businessAssignment && !isOpenAi && businessAssignment.workerCapUsdCents > 100) throw new Error("The approved worker cap exceeds the legacy provider limit.");
  const providerConfiguration: ProviderConfiguration = isOpenAi
    ? { providerMode: "openai", providerChain: ["chatgpt", "openai"],
        monthlyLimitNanos: integer(data.monthlyLimitNanos ?? configuredLifetime, "monthly limit", 1_000_000_000_000) }
    : isChatGpt ? { providerMode: "chatgpt", providerChain: ["chatgpt"] }
      : { providerMode: "openrouter", providerChain: ["openrouter"] };
  const chiefProfile = data.chiefProfile === undefined ? undefined : record(data.chiefProfile);
  if (chiefProfile && (typeof chiefProfile.avatar !== "string" || chiefProfile.avatar.length > 150_000 ||
      typeof chiefProfile.description !== "string" || chiefProfile.description.length > 240 ||
      typeof chiefProfile.preference !== "string" || chiefProfile.preference.length > 240)) {
    throw new Error("Invalid Chief of Staff display profile.");
  }
  return {
    name: data.name, instructions: data.instructions,
    ...(typeof data.avatar === "string" && data.avatar.length <= 150_000 ? { avatar: data.avatar } : {}),
    ...(chiefProfile ? { chiefProfile: { avatar: String(chiefProfile.avatar), description: String(chiefProfile.description), preference: String(chiefProfile.preference) } } : {}),
    ...(typeof data.proposalJobId === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(data.proposalJobId) ? { proposalJobId: data.proposalJobId } : {}),
    keyEnv: wasOpenRouter || isChatGpt || isOpenAi ? data.keyEnv : `${data.keyEnv}_OPENROUTER`,
    createdAt: typeof data.createdAt === "number" && Number.isSafeInteger(data.createdAt) &&
      data.createdAt > 0 ? data.createdAt : undefined,
    ...providerConfiguration, lifetimeLimitNanos,
    dailyLimitNanos: Math.min(configuredDailyLimitNanos, lifetimeLimitNanos),
    maxTurns: integer(data.maxTurns, "turn limit", 12),
    maxJobTokens: integer(data.maxJobTokens ?? jobDefaults.maxJobTokens, "job token limit", 1_000_000),
    maxJobMs: integer(data.maxJobMs ?? jobDefaults.maxJobMs, "job active time limit", 300_000),
    maxJobRetries: integer(data.maxJobRetries ?? jobDefaults.maxJobRetries, "job retry limit", 10, 0),
    unattended: data.unattended === undefined ? (wasOpenRouter ? undefined : false) : data.unattended === false ? false : {
      maxRequestNanos: integer(record(data.unattended).maxRequestNanos, "request spending ceiling", 1_000_000_000),
    },
    ...(businessAssignment ? { businessAssignment } : {}),
  };
}

export function stateFile(directory: string): string {
  const file = path.join(directory, "state.db");
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error("Agent database must be a dedicated regular file.");
  return file;
}

export function setUnattended(directory: string, limits?:
  { monthlyLimitNanos: number; maxRequestNanos: number } |
  { dailyLimitNanos: number; lifetimeLimitNanos: number; maxRequestNanos: number }): void {
  const config = loadAgent(directory);
  if (limits) {
    if (config.providerMode === "chatgpt") throw new Error("ChatGPT plan jobs require a manual start while provider request caps are unavailable.");
    if (config.providerMode === "openai") {
      if (!("monthlyLimitNanos" in limits)) throw new Error("OpenAI uses a monthly spending limit.");
      config.monthlyLimitNanos = integer(limits.monthlyLimitNanos, "monthly limit", 1_000_000_000_000);
      config.unattended = { maxRequestNanos: integer(limits.maxRequestNanos, "request ceiling", Math.min(config.monthlyLimitNanos, 1_000_000_000)) };
    } else {
      if ("monthlyLimitNanos" in limits) throw new Error("OpenRouter uses daily and lifetime limits.");
      config.lifetimeLimitNanos = integer(limits.lifetimeLimitNanos, "lifetime limit", 1_000_000_000_000);
      config.dailyLimitNanos = integer(limits.dailyLimitNanos, "daily limit", config.lifetimeLimitNanos);
      config.unattended = { maxRequestNanos: integer(limits.maxRequestNanos, "request ceiling", Math.min(config.dailyLimitNanos, 1_000_000_000)) };
    }
  } else {
    config.unattended = false;
  }
  const { providerMode: _providerMode, ...saved } = config;
  saveAgentConfig(directory, saved);
}

function saveAgentConfig(directory: string, config: Partial<AgentConfig>): void {
  const file = path.join(directory, "agent.json");
  const temporary = path.join(directory, `.config-${randomUUID()}`);
  try {
    const current = record(JSON.parse(fs.readFileSync(file, "utf8")));
    fs.writeFileSync(temporary, JSON.stringify({ ...current, ...config }, null, 2) + "\n",
      { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function saveAgentProfile(directory: string, profile:
  { name: string; avatar: string } | { name: string; chiefProfile: NonNullable<AgentConfig["chiefProfile"]> }): void {
  saveAgentConfig(directory, profile);
}

export async function initializeAgent(id: string, instructions: string, from?: string): Promise<string> {
  if (!instructions.trim() || instructions.length > 8_000) throw new Error("Instructions must be 1 to 8,000 characters.");
  return saveNewAgent({ id, name: id, instructions }, from);
}

async function saveNewAgent({ id, name, instructions, openRouterKey, provider = "openrouter", businessAssignment, proposalJobId }: Omit<NewAgentInput, "openRouterKey"> & {
  openRouterKey?: string;
}, from?: string, managedLimit?: number): Promise<string> {
  const directory = agentDirectory(id);
  const parent = path.dirname(directory);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const config: AgentConfig = {
    name, instructions, keyEnv: `ARCHIPELAGO_KEY_${id.toUpperCase().replaceAll("-", "_")}`,
    createdAt: Date.now(),
    providerChain: provider === "openai" ? ["chatgpt", "openai"] : [provider],
    dailyLimitNanos: 100_000_000, lifetimeLimitNanos: 1_000_000_000, maxTurns: 6,
    ...jobDefaults,
    ...(openRouterKey || provider === "chatgpt" ? { unattended: false } : {}),
    ...(provider === "openai" ? {
      monthlyLimitNanos: managedLimit ?? openAiLimits.monthlyLimitNanos,
      unattended: { maxRequestNanos: Math.min(managedLimit ?? openAiLimits.maxRequestNanos, openAiLimits.maxRequestNanos,
        businessAssignment ? businessAssignment.workerCapUsdCents * 10_000_000 : openAiLimits.monthlyLimitNanos) },
    } : {}),
    ...(businessAssignment ? { businessAssignment: parseBusinessAssignment(businessAssignment) } : {}),
    ...(proposalJobId ? { proposalJobId } : {}),
  };
  const temporary = fs.mkdtempSync(path.join(parent, ".init-"));
  try {
    fs.mkdirSync(path.join(temporary, "workspace"), { mode: 0o700 });
    if (from) {
      const source = new Database(from, { readonly: true, fileMustExist: true });
      try {
        await source.backup(path.join(temporary, "state.db"));
      } finally {
        source.close();
      }
      fs.chmodSync(path.join(temporary, "state.db"), 0o600);
    }
    if (openRouterKey) {
      const credentials = path.join(temporary, "credentials");
      fs.mkdirSync(credentials, { mode: 0o700 });
      fs.writeFileSync(path.join(credentials, "openrouter.key"), openRouterKey, { mode: 0o600, flag: "wx", flush: true });
    }
    fs.writeFileSync(path.join(temporary, "agent.json"), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    const db = createDatabase(stateFile(temporary));
    try {
      const jobs = new JobStore(db.raw, false);
      db.setIdentity("archipelago_id", id);
      if (provider === "openai" && managedLimit === undefined) {
        jobs.enqueueOnce("initial-review", id === "chief-of-staff"
          ? "Read growth_status and review the sales pipeline with sales_list if available. Prioritize existing funded work, then a bounded cash-first buyer test. Recommend one next action supported by actual evidence and available capital. Draft an offer only for a qualified, consented contact. Ask for missing information and leave external actions for owner review."
          : "Review your approved instructions and local evidence. Prepare a useful first work draft, identify any missing information, and ask for approval before spending, contacting anyone, or making external changes.");
      }
    } finally {
      db.close();
    }
    fs.chmodSync(stateFile(temporary), 0o600);
    if (fs.existsSync(directory)) throw new Error("Agent already exists.");
    fs.renameSync(temporary, directory);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return directory;
}

export async function createConfiguredAgent(input: NewAgentInput): Promise<string> {
  const id = input.id.trim();
  const name = input.name.trim();
  const instructions = input.instructions.trim();
  if (!isAgentId(id)) throw new Error("Agent ID must use lowercase letters, digits, and hyphens.");
  if (!name || name.length > 120 || !instructions || instructions.length > 8_000) {
    throw new Error("Enter an agent name and instructions within the allowed limits.");
  }
  if (input.businessAssignment && (input.businessAssignment.workerCapUsdCents === 0) !== (input.provider === "chatgpt")) {
    throw new Error("The worker provider does not match the approved business plan.");
  }
  if (input.businessAssignment && input.provider !== "openai" && input.businessAssignment.workerCapUsdCents > 100) {
    throw new Error("The approved worker cap exceeds the legacy provider limit.");
  }
  if (input.provider === "chatgpt" || input.provider === "openai") {
    const { chatGptStatus } = await import("./inference/chatgpt-session.js");
    if (!chatGptStatus().connected) throw new Error("Connect your ChatGPT account first.");
    return saveNewAgent({ id, name, instructions, provider: input.provider, businessAssignment: input.businessAssignment, proposalJobId: input.proposalJobId });
  }
  const openRouterKey = input.openRouterKey?.trim();
  if (!openRouterKey || !/^[\x21-\x7e]{1,4096}$/.test(openRouterKey)) {
    throw new Error("Enter a valid OpenRouter API key.");
  }
  return saveNewAgent({ id, name, instructions, openRouterKey,
    businessAssignment: input.businessAssignment, proposalJobId: input.proposalJobId });
}

// Managed peers receive only their scoped Job after publication is confirmed.
export async function createManagedConfiguredAgent(input:{id:string;name:string;instructions:string;proposalJobId:string},limit:number){
  if(!isAgentId(input.id)||!input.name.trim()||input.name.length>120||
    !input.instructions.trim()||input.instructions.length>8000||!Number.isSafeInteger(limit)||limit<1||limit>1_000_000_000_000)
    throw Error("Invalid managed Agent configuration.");
  const {openAiStatus}=await import("./inference/openai-session.js");
  const {chatGptStatus}=await import("./inference/chatgpt-session.js");
  if(!openAiStatus().connected||!chatGptStatus().connected)throw Error("Connect the approved providers first.");
  return saveNewAgent({...input,provider:"openai"},undefined,limit);
}

export function readProviderCredential(directory: string, provider: ProviderId): string {
  const credentialDirectory = path.join(directory, "credentials");
  const file = path.join(credentialDirectory, `${provider}.key`);
  const directoryInfo = fs.lstatSync(credentialDirectory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || (directoryInfo.mode & 0o077) !== 0) {
    throw new Error("Provider credentials directory is not private.");
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() ||
        (info.mode & 0o077) !== 0 || info.size > 4096) {
      throw new Error("Unsafe provider credential file.");
    }
    const key = fs.readFileSync(fd, "utf8").trim();
    if (!key) throw new Error("Provider credential is empty.");
    return key;
  } finally {
    fs.closeSync(fd);
  }
}
