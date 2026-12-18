import { estimateCostUsd } from './ai-usage-pricing';

describe('estimateCostUsd', () => {
  it('computes cost for claude-opus-5 from the pricing table', () => {
    // 1M input @ $5/M + 1M output @ $25/M = $30
    expect(estimateCostUsd('claude-opus-5', 1_000_000, 1_000_000)).toBe(30);
  });

  it('computes cost for claude-sonnet-5', () => {
    // 1M input @ $2/M + 1M output @ $10/M = $12
    expect(estimateCostUsd('claude-sonnet-5', 1_000_000, 1_000_000)).toBe(12);
  });

  it('computes cost for claude-haiku-4-5', () => {
    // 1M input @ $1/M + 1M output @ $5/M = $6
    expect(estimateCostUsd('claude-haiku-4-5', 1_000_000, 1_000_000)).toBe(6);
  });

  it('falls back to claude-opus-5 pricing for an unrecognized model', () => {
    expect(estimateCostUsd('some-future-model', 1_000_000, 1_000_000)).toBe(30);
  });

  it('returns 0 for zero tokens', () => {
    expect(estimateCostUsd('claude-opus-5', 0, 0)).toBe(0);
  });

  it('scales linearly with token count', () => {
    expect(estimateCostUsd('claude-opus-5', 500_000, 0)).toBe(2.5);
  });

  it('rounds to 6 decimal places', () => {
    const cost = estimateCostUsd('claude-opus-5', 1, 1);
    expect(cost).toBeCloseTo(0.00003, 6);
  });

  it('prices cache writes at 1.25x and cache reads at 0.1x input rate (#818)', () => {
    // cache creation: 1M * $5/M * 1.25 = $6.25
    expect(estimateCostUsd('claude-opus-5', 0, 0, { cacheCreationInputTokens: 1_000_000 })).toBe(6.25);
    // cache read: 1M * $5/M * 0.1 = $0.5
    expect(estimateCostUsd('claude-opus-5', 0, 0, { cacheReadInputTokens: 1_000_000 })).toBe(0.5);
  });

  it('adds cache token cost to uncached input/output (#818)', () => {
    const noCache = estimateCostUsd('claude-opus-5', 1000, 500);
    const withCache = estimateCostUsd('claude-opus-5', 1000, 500, {
      cacheCreationInputTokens: 200,
      cacheReadInputTokens: 2000,
    });
    expect(withCache).toBeGreaterThan(noCache);
    // delta = 200/1M*5*1.25 + 2000/1M*5*0.1 = 0.00125 + 0.001 = 0.00225
    expect(withCache - noCache).toBeCloseTo(0.00225, 6);
  });
});
