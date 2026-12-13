import type Database from "better-sqlite3";
import { MandateError, requireMandate } from "../operating-mandate.js";
import type { ChatMessage, InferenceClient, InferenceOptions, InferenceResponse } from "../types.js";

export class InferenceStop extends Error {
  constructor(
    readonly kind: "auth" | "budget" | "usage" | "transport" | "limit",
    message: string,
    readonly reason?: "definitive-throttle",
  ) {
    super(message);
  }
}

export class ProviderUnavailable extends InferenceStop {}

export class ResourceWait extends InferenceStop {
  constructor(message: string, readonly requiredNanos?: number, kind: "auth" | "budget" = "budget") {
    super(kind, message);
  }
}

export function requireModelAuthority(provider: "openai" | "openrouter", usdNanos: number) {
  try {
    if (provider === "openai") requireMandate("openAi", { usdNanos });
    else requireMandate({ usdNanos });
  } catch (error) {
    if (error instanceof MandateError) throw new InferenceStop("auth", error.message);
    throw error;
  }
}

export interface ProviderRequestContext {
  db: Database.Database;
  rateLimited?: (provider: "openai" | "chatgpt" | "openrouter", response: Response) => void;
  beforeDispatch?: (provider: "openai" | "chatgpt" | "openrouter") => void;
  jobId?: string;
  jobBudget?: {
    maxCalls: number;
    maxTokens: number;
    used: () => { calls: number; tokens: number };
  };
  transport?: typeof fetch;
  signal?: AbortSignal;
}

export type ProviderChatOptions = InferenceOptions & {
  purpose?: string;
  toolChoice?: "auto" | "none" | "required" | Record<string, unknown>;
  responseFormat?: { type: "json_object" | "text" };
};

export type SubagentCapability = "text" | "workspace-tools";
export type BoundedModelOption = {
  provider: "openrouter" | "openai";
  model: string;
  available: boolean;
  capabilities: SubagentCapability[];
  priceNanosPerToken: { input: number; output: number };
  priceBasis: string;
  requestCeilingNanos: number;
  remainingAllowanceNanos: number;
  minimumReservationNanos: number;
  reservation: "request-ceiling" | "token-count";
};

export interface ProviderClient extends InferenceClient {
  chat(messages: ChatMessage[], options?: ProviderChatOptions): Promise<InferenceResponse>;
  boundedModel?: () => BoundedModelOption;
}
