import type {
  BetaCacheControlEphemeral,
  BetaTextBlockParam,
} from '@anthropic-ai/sdk/resources/beta/messages';
import type { RunnableToolLike } from './tools/tool-set.types';
import type { CacheTokenUsage } from './ai-usage-pricing';

/**
 * Prompt-cache support shared by every Anthropic request path (#818).
 *
 * The system prompt and the resolved tool set are byte-identical for all
 * requests of a given tool set, and are resent on every tool-runner iteration.
 * Marking the end of that stable prefix with an ephemeral breakpoint lets the
 * API bill repeated prefixes as cache reads instead of full input tokens.
 */

export const PROMPT_CACHE_CONTROL: Readonly<BetaCacheControlEphemeral> =
  Object.freeze({ type: 'ephemeral' });

/**
 * System prompt as a single cacheable text block. Kept as a helper so every
 * caller uses exactly the same block shape — an accidental string/system
 * array mismatch would change the cached prefix and silently cause misses.
 */
export function cachedSystemPrompt(prompt: string): BetaTextBlockParam[] {
  return [
    {
      type: 'text',
      text: prompt,
      cache_control: { ...PROMPT_CACHE_CONTROL },
    },
  ];
}

/**
 * Places the second breakpoint after the tool definitions.
 *
 * `resolveToolSet` returns tools in a deterministic order; this only adds
 * `cache_control` to the final tool, so the cached prefix covers the whole
 * tool set without depending on the caller's array mutation.
 */
export function withCachedTools<T extends { cache_control?: BetaCacheControlEphemeral | null }>(
  tools: T[],
): T[] {
  if (tools.length === 0) return tools;
  const last = tools[tools.length - 1];
  return [
    ...tools.slice(0, -1),
    { ...last, cache_control: { ...PROMPT_CACHE_CONTROL } },
  ];
}

/** Usage fields exposed by Anthropic's BetaMessage (cache fields are optional on some SDK paths). */
export interface AnthropicUsageLike {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/**
 * Extracts cache token counts from a message usage object. Returns undefined
 * when the SDK response does not report cache fields, so callers can keep
 * their previous `recordUsage` arity for legacy/mocked responses.
 */
export function readCacheTokenUsage(
  usage: AnthropicUsageLike | undefined,
): CacheTokenUsage | undefined {
  const creation = usage?.cache_creation_input_tokens;
  const read = usage?.cache_read_input_tokens;
  if (typeof creation !== 'number' || typeof read !== 'number') return undefined;
  return {
    cacheCreationInputTokens: Math.max(0, Math.trunc(creation)),
    cacheReadInputTokens: Math.max(0, Math.trunc(read)),
  };
}

/**
 * RecordUsage argument list for a completed message.
 *
 * Existing four/five-argument call sites stay byte-for-byte compatible when
 * no cache fields are reported; when they are, the cache token object is the
 * sixth argument (after the tool-set attribution).
 */
export type RecordUsageArgs = [
  userId: string | null,
  model: string,
  inputTokens: number,
  outputTokens: number,
  toolSet?: string,
  cacheTokens?: CacheTokenUsage,
];

export function recordUsageArgs(
  userId: string | null,
  model: string,
  usage: AnthropicUsageLike,
  toolSet = 'chat',
): RecordUsageArgs {
  const cacheTokens = readCacheTokenUsage(usage);
  if (cacheTokens) {
    return [
      userId,
      model,
      usage.input_tokens,
      usage.output_tokens,
      toolSet,
      cacheTokens,
    ];
  }
  if (toolSet === 'chat') {
    return [userId, model, usage.input_tokens, usage.output_tokens];
  }
  return [userId, model, usage.input_tokens, usage.output_tokens, toolSet];
}

/** Type guard used by request-shape tests and by runtime diagnostics. */
export function isCachedTool(tool: RunnableToolLike): boolean {
  return tool.cache_control?.type === 'ephemeral';
}
