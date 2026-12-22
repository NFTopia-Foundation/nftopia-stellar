import { PROMPT_CACHE_CONTROL, cachedSystemPrompt, readCacheTokenUsage, recordUsageArgs, withCachedTools } from './ai-cache';

describe('ai-cache helpers (#818)', () => {
  it('builds a cacheable system prompt block', () => {
    expect(cachedSystemPrompt('hello')).toEqual([
      { type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('adds cache_control only to the last tool (stable prefix)', () => {
    const tools = [
      { name: 'a', input_schema: {}, run: jest.fn(), parse: jest.fn() },
      { name: 'b', input_schema: {}, run: jest.fn(), parse: jest.fn() },
    ] as any;
    const cached = withCachedTools(tools);
    expect(cached[0].cache_control).toBeUndefined();
    expect(cached[1].cache_control).toEqual({ type: 'ephemeral' });
    // does not mutate original last tool shape except via copy
    expect(tools[1].cache_control).toBeUndefined();
  });

  it('reads cache token usage and builds recordUsage args', () => {
    expect(readCacheTokenUsage({ input_tokens: 1, output_tokens: 2 })).toBeUndefined();
    expect(
      readCacheTokenUsage({
        input_tokens: 1,
        output_tokens: 2,
        cache_creation_input_tokens: 10,
        cache_read_input_tokens: 20,
      }),
    ).toEqual({ cacheCreationInputTokens: 10, cacheReadInputTokens: 20 });

    expect(
      recordUsageArgs('u', 'm', {
        input_tokens: 1,
        output_tokens: 2,
        cache_creation_input_tokens: 10,
        cache_read_input_tokens: 20,
      } as any, 'chat'),
    ).toEqual(['u', 'm', 1, 2, 'chat', { cacheCreationInputTokens: 10, cacheReadInputTokens: 20 }]);

    expect(
      recordUsageArgs('u', 'm', { input_tokens: 1, output_tokens: 2 } as any, 'chat'),
    ).toEqual(['u', 'm', 1, 2]);
  });

  it('exports a stable ephemeral breakpoint constant', () => {
    expect(PROMPT_CACHE_CONTROL).toEqual({ type: 'ephemeral' });
  });
});
