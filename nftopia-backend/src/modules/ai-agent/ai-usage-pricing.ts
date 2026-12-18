export interface ModelPricing {
  /** USD per 1,000,000 input tokens. */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens. */
  outputPerMillion: number;
}

/**
 * Cache token counts reported by Anthropic's `usage` object (#818).
 * `cacheCreationInputTokens` are billed at 1.25x the normal input rate;
 * `cacheReadInputTokens` at 0.1x. Both are tracked separately so savings
 * (or a silent cache miss) are visible in usage records and metrics.
 */
export interface CacheTokenUsage {
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
}

/** Anthropic prompt-cache billing multipliers relative to base input price. */
export const CACHE_CREATION_MULTIPLIER = 1.25;
export const CACHE_READ_MULTIPLIER = 0.1;

/**
 * Per-model Anthropic API pricing used to estimate spend for a chat turn.
 * Used for reporting only — cap enforcement itself is token-count based
 * (AI_CHAT_DAILY_TOKEN_CAP / AI_CHAT_MONTHLY_TOKEN_CAP).
 */
const MODEL_PRICING: Readonly<Record<string, ModelPricing>> = {
  'claude-opus-5': { inputPerMillion: 5, outputPerMillion: 25 },
  'claude-sonnet-5': { inputPerMillion: 2, outputPerMillion: 10 },
  'claude-haiku-4-5': { inputPerMillion: 1, outputPerMillion: 5 },
};

/** Pricing used when a model id isn't in the table — matches the model AiAgentService requests. */
const DEFAULT_PRICING: ModelPricing = MODEL_PRICING['claude-opus-5'];

/**
 * Estimated USD cost of a chat turn, rounded to 6 decimal places.
 *
 * Cache tokens are optional so existing callers keep the same signature;
 * when present they are added to (not substituted for) the regular input
 * tokens reported by Anthropic.
 */
export function estimateCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheTokens: CacheTokenUsage = {},
): number {
  const pricing = MODEL_PRICING[model] ?? DEFAULT_PRICING;
  const cacheCreation = Math.max(0, cacheTokens.cacheCreationInputTokens ?? 0);
  const cacheRead = Math.max(0, cacheTokens.cacheReadInputTokens ?? 0);
  const cost =
    (inputTokens / 1_000_000) * pricing.inputPerMillion +
    (outputTokens / 1_000_000) * pricing.outputPerMillion +
    (cacheCreation / 1_000_000) *
      pricing.inputPerMillion *
      CACHE_CREATION_MULTIPLIER +
    (cacheRead / 1_000_000) * pricing.inputPerMillion * CACHE_READ_MULTIPLIER;
  return Math.round(cost * 1e6) / 1e6;
}
