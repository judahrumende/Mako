import { createLogger } from "../observability/logger.js";

const logger = createLogger("database");

export function safeJsonParse<T>(raw: string, fallback: T, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    logger.error(`JSON parse failed in ${context}`, error instanceof Error ? error : undefined);
    return fallback;
  }
}

export function parseStoredArray<T>(raw: string | null, context: string): T[] {
  const value = safeJsonParse<unknown>(raw || "[]", [], context);
  if (Array.isArray(value)) return value;
  logger.error(`Expected an array in ${context}`);
  return [];
}
