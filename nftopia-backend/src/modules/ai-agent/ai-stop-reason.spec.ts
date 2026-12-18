import { UnprocessableEntityException } from '@nestjs/common';
import {
  AI_MODEL_REFUSED_CODE,
  AI_REFUSAL_USER_MESSAGE,
  AI_RESPONSE_TRUNCATED_CODE,
  AI_TRUNCATION_MESSAGE,
  assessStopReason,
  buildModelRefusalReason,
  refusalException,
  truncatedException,
} from './ai-stop-reason';

describe('ai-stop-reason (#819)', () => {
  it('classifies normal stop reasons as ok', () => {
    expect(assessStopReason({ stop_reason: 'end_turn' })).toEqual({
      outcome: 'ok',
      stopReason: 'end_turn',
      refusal: null,
    });
    expect(assessStopReason({ stop_reason: 'tool_use' }).outcome).toBe('ok');
    expect(assessStopReason({ stop_reason: 'pause_turn' }).outcome).toBe('ok');
    expect(
      assessStopReason({ stop_reason: null, stop_details: null }).outcome,
    ).toBe('ok');
    // Older/mocked messages that omit stop_reason are treated as normal.
    expect(assessStopReason({} as { stop_reason: null }).outcome).toBe('ok');
  });

  it('extracts refusal details when present', () => {
    const assessment = assessStopReason({
      stop_reason: 'refusal',
      stop_details: {
        type: 'refusal',
        category: 'cyber',
        explanation: 'Declined by policy.',
      } as never,
    });

    expect(assessment).toEqual({
      outcome: 'refusal',
      stopReason: 'refusal',
      refusal: {
        category: 'cyber',
        explanation: 'Declined by policy.',
      },
    });
  });

  it('tolerates missing or non-refusal stop_details', () => {
    expect(
      assessStopReason({ stop_reason: 'refusal', stop_details: null }),
    ).toMatchObject({
      outcome: 'refusal',
      refusal: { category: null, explanation: null },
    });
    expect(assessStopReason({ stop_reason: 'refusal' }).refusal).toEqual({
      category: null,
      explanation: null,
    });
  });

  it('classifies max_tokens as truncated', () => {
    expect(assessStopReason({ stop_reason: 'max_tokens' })).toEqual({
      outcome: 'truncated',
      stopReason: 'max_tokens',
      refusal: null,
    });
  });

  it('builds structured refusal and truncation exceptions', () => {
    const refusal = refusalException({
      category: 'general_harms',
      explanation: null,
    });
    expect(refusal).toBeInstanceOf(UnprocessableEntityException);
    expect(refusal.getResponse()).toEqual({
      statusCode: 422,
      code: AI_MODEL_REFUSED_CODE,
      message: AI_REFUSAL_USER_MESSAGE,
      category: 'general_harms',
    });

    const truncated = truncatedException();
    expect(truncated.getResponse()).toEqual({
      statusCode: 422,
      code: AI_RESPONSE_TRUNCATED_CODE,
      message: AI_TRUNCATION_MESSAGE,
    });
  });

  it('builds a model_refused flag reason with category and optional explanation', () => {
    expect(
      buildModelRefusalReason({ category: 'cyber', explanation: null }),
    ).toMatch(/^model_refused:/);
    expect(
      buildModelRefusalReason({ category: 'cyber', explanation: null }),
    ).toContain('category: cyber');
    expect(
      buildModelRefusalReason({
        category: 'general_harms',
        explanation: 'Refused.',
      }),
    ).toContain('Refused.');
    expect(buildModelRefusalReason(null)).toContain('unspecified');
  });
});
