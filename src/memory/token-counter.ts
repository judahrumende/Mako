import { getEncoding, type Tiktoken } from "js-tiktoken";

const MAX_TOKEN_CACHE_SIZE = 10_000;

export interface TokenCounter {
  countTokens(text: string, model?: string): number;
  cache: Map<string, number>;
  countBatch(texts: string[]): number[];
}

function enforceLruLimit(cache: Map<string, number>): void {
  if (cache.size <= MAX_TOKEN_CACHE_SIZE) return;
  const oldestKey = cache.keys().next().value;
  if (oldestKey !== undefined) {
    cache.delete(oldestKey);
  }
}

function formatCacheKey(text: string, model?: string): string {
  return `${model ?? "default"}::${text}`;
}

export function createTokenCounter(): TokenCounter {
  const cache = new Map<string, number>();
  let encoder: Tiktoken | null = null;

  try {
    encoder = getEncoding("cl100k_base");
  } catch {
    encoder = null;
  }

  const countTokens = (text: string, model?: string): number => {
    const normalizedText = text ?? "";
    const key = formatCacheKey(normalizedText, model);

    const cached = cache.get(key);
    if (cached !== undefined) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }

    let count: number;
    if (encoder) {
      try {
        count = encoder.encode(normalizedText).length;
      } catch {
        count = Math.ceil(normalizedText.length / 3.5);
      }
    } else {
      count = Math.ceil(normalizedText.length / 3.5);
    }

    cache.set(key, count);
    enforceLruLimit(cache);
    return count;
  };

  const countBatch = (texts: string[]): number[] =>
    texts.map((text) => countTokens(text));

  return {
    countTokens,
    cache,
    countBatch,
  };
}

let tokenCounter: TokenCounter | null = null;

/**
 * Estimate token count from text length.
 * Conservative estimate: ~4 characters per token for English text.
 */
export function estimateTokens(text: string): number {
  const content = text ?? "";
  const legacyEstimate = Math.ceil(content.length / 4);
  try {
    if (!tokenCounter) {
      tokenCounter = createTokenCounter();
    }
    const tokens = tokenCounter.countTokens(content);
    if (Number.isFinite(tokens) && tokens > 0) {
      // Keep a conservative floor to avoid under-budgeting context.
      return Math.max(tokens, legacyEstimate);
    }
  } catch {
    // Fallback to conservative character heuristic if token counter is unavailable.
  }
  return legacyEstimate;
}
