import type { logos } from "./logos";
// Artificial Analysis model summaries, 12 Dec 2026. USD per million tokens, standard processing.
const observations = [
  {
    value: "gpt-6.2-astra",
    label: "GPT-6.2 Astra",
    provider: "OpenAI",
    slug: "gpt-6-2-astra",
    profile: "Max",
    score: 62,
    tps: 38,
    tokens: 1000000,
    input: 8,
    output: 40,
    hasSpeedConfiguration: false,
  },
  {
    value: "claude-fable-5.2",
    label: "Claude Fable 5.2",
    provider: "Anthropic",
    slug: "claude-fable-5-2",
    profile: "Max, default fallback",
    score: 65,
    tps: 108,
    tokens: 1000000,
    input: 8,
    output: 40,
    hasSpeedConfiguration: true,
  },
  {
    value: "gemini-4-neon",
    label: "Gemini 4 Neon",
    provider: "Google",
    slug: "gemini-4-neon",
    profile: "Xhigh",
    score: 62,
    tps: 113,
    tokens: 1000000,
    input: 3,
    output: 15,
    hasSpeedConfiguration: false,
  },
  {
    value: "gpt-6-luna",
    label: "GPT-6 Luna",
    provider: "OpenAI",
    slug: "gpt-6-luna",
    profile: "Max",
    score: 28,
    tps: 148,
    tokens: 1000000,
    input: 0.1,
    output: 0.5,
    hasSpeedConfiguration: true,
  },
] as const;
export type LlmModel = {
  value: string;
  label: string;
  provider: keyof typeof logos;
  description: string;
  contextWindow: string;
  inputPrice: string;
  outputPrice: string;
  hasSpeedConfiguration?: boolean;
  score: number;
  tps: number;
  source: string;
  metrics: Record<"intelligence" | "speed" | "context" | "cost", number>;
};
const peak = (key: "tokens" | "score" | "tps") =>
  Math.max(...observations.map((m) => m[key]));
const blend = (m: (typeof observations)[number]) =>
  (3 * m.input + m.output) / 4;
const costs = observations.map(blend);
const best = Math.min(...costs),
  worst = Math.max(...costs);
const segments = (fraction: number) =>
  Math.round(10 * Math.max(0, Math.min(1, fraction)));
export const models: LlmModel[] = observations.map((m) => ({
  ...m,
  description: m.profile + " · Standard pricing",
  source: "https://artificialanalysis.ai/models/" + m.slug,
  contextWindow: m.tokens / 1e6 + "M tokens",
  inputPrice: "$" + m.input.toFixed(2),
  outputPrice: "$" + m.output.toFixed(2),
  metrics: {
    intelligence: segments(m.score / peak("score")),
    speed: segments(m.tps / peak("tps")),
    context: segments(m.tokens / peak("tokens")),
    cost: segments(
      worst === best
        ? 1
        : 1 - Math.log(blend(m) / best) / Math.log(worst / best),
    ),
  },
}));
