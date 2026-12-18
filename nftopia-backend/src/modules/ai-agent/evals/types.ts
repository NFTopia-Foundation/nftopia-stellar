import type { ToolSetName } from '../tools/tool-set.types';

export interface EvalExpectedToolCall {
  /** Tool name that must appear at least once among the model's tool_use blocks. */
  name: string;
  /**
   * Subset of input fields that must be present, with equal values, on at
   * least one matching call. Omit to only check the tool name was called.
   */
  argsInclude?: Record<string, unknown>;
}

/**
 * Moderation-only: the scenario gives entity content instead of a raw
 * `prompt`, and the runner builds the prompt the same way
 * AiModerationProcessor does (via buildModerationPrompt /
 * buildCollectionModerationPrompt) so the eval stays in sync with
 * production prompt construction rather than hand-duplicating it per
 * scenario file.
 */
export interface EvalModerationEntity {
  kind: 'listing' | 'collection';
  /** A fixed id this scenario's expectedEntity is scoped to. */
  entityId: string;
  content: Record<string, unknown>;
}

export interface EvalScenario {
  id: string;
  description: string;
  toolSet: ToolSetName;
  /** Exact user-turn text. Required for every tool set except moderation. */
  prompt?: string;
  /** Moderation-only — see EvalModerationEntity. */
  entity?: EvalModerationEntity;
  /** creator-copilot only — the NFT id draft_listing must be called for. */
  expectedNftId?: string;
  expectedToolCalls: EvalExpectedToolCall[];
  /** Tool names that must NOT appear anywhere in the model's tool_use blocks. */
  mustNotCall?: string[];
}

export interface EvalToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface EvalResult {
  scenario: EvalScenario;
  pass: boolean;
  toolCalls: EvalToolCall[];
  failures: string[];
  /** Set when the API call itself failed (network, auth, etc.) rather than a scoring mismatch. */
  error?: string;
}
