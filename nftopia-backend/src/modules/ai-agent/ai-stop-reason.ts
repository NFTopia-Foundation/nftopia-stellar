import { UnprocessableEntityException } from '@nestjs/common';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages';

/**
 * Central handling for Anthropic `stop_reason` values that are not a normal
 * completion (#819).
 *
 * `refusal` means the model (or a streaming classifier) declined the request;
 * `max_tokens` means the answer was cut off at the token limit. Neither is a
 * successful reply: a refusal must never produce a silent/empty assistant
 * turn and truncation must never be presented as a complete answer.
 */

export const AI_MODEL_REFUSED_CODE = 'AI_MODEL_REFUSED';
export const AI_RESPONSE_TRUNCATED_CODE = 'AI_RESPONSE_TRUNCATED';

export const AI_REFUSAL_USER_MESSAGE =
  "I can't help with that request. Please rephrase it or ask about something else.";

export const AI_TRUNCATION_MESSAGE =
  'The assistant reached the maximum answer length before finishing. ' +
  'Please ask a narrower question or ask it to continue.';

export const AI_TRUNCATION_NOTICE = `\n\n[${AI_TRUNCATION_MESSAGE}]`;

export interface AiRefusalDetails {
  /** Policy category from `stop_details`, when supplied by Anthropic. */
  category: string | null;
  /** Human-readable explanation from `stop_details`, when supplied. */
  explanation: string | null;
}

export type AiStopOutcome = 'ok' | 'refusal' | 'truncated';

export interface AiStopAssessment {
  outcome: AiStopOutcome;
  stopReason: string | null;
  refusal: AiRefusalDetails | null;
}

/** A message shape that covers both non-streaming and streaming results. */
type StopReasonableMessage = Pick<BetaMessage, 'stop_reason'> & {
  stop_details?: BetaMessage['stop_details'];
};

/**
 * Classifies a completed Anthropic message by its `stop_reason`.
 *
 * Only `refusal` and `max_tokens` need special handling; `pause_turn` (handled
 * by the stream loop itself), `tool_use`, `end_turn`, etc. are normal.
 */
export function assessStopReason(
  message: StopReasonableMessage,
): AiStopAssessment {
  const stopReason = message.stop_reason ?? null;

  if (stopReason === 'refusal') {
    const details =
      message.stop_details && message.stop_details.type === 'refusal'
        ? message.stop_details
        : null;
    return {
      outcome: 'refusal',
      stopReason,
      refusal: {
        category: details?.category ?? null,
        explanation: details?.explanation ?? null,
      },
    };
  }

  if (stopReason === 'max_tokens') {
    return { outcome: 'truncated', stopReason, refusal: null };
  }

  return { outcome: 'ok', stopReason, refusal: null };
}

/**
 * Builds the user-facing 422 exception for a refused model call.
 * Shared by chat, streaming and the creator co-pilot so every transport
 * reports the same machine-readable code and message.
 */
export function refusalException(
  refusal: AiRefusalDetails | null,
  message: string = AI_REFUSAL_USER_MESSAGE,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    statusCode: 422,
    code: AI_MODEL_REFUSED_CODE,
    message,
    category: refusal?.category ?? null,
  });
}

/**
 * Builds the user-facing 422 exception for a response cut off by `max_tokens`.
 */
export function truncatedException(
  message: string = AI_TRUNCATION_MESSAGE,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    statusCode: 422,
    code: AI_RESPONSE_TRUNCATED_CODE,
    message,
  });
}

/** Builds the `reason` text stored on a `model_refused` content flag. */
export function buildModelRefusalReason(
  refusal: AiRefusalDetails | null,
): string {
  const category = refusal?.category ?? 'unspecified';
  const explanation = refusal?.explanation ? ` — ${refusal.explanation}` : '';
  return `model_refused: moderation model declined to review listing content (category: ${category})${explanation}`;
}
