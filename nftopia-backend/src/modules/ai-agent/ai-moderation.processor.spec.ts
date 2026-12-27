// Anthropic() reads ANTHROPIC_API_KEY at construction time — see
// ai-agent.service.spec.ts for why this must be set before the processor
// (and its internal `new Anthropic()`) is ever constructed.
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

import type { Job } from 'bull';
import type { Logger } from '@nestjs/common';
import { AiModerationProcessor } from './ai-moderation.processor';
import { registerToolSet, unregisterToolSet } from './tools/tool-set.registry';
import type {
  CollectionModerationJobData,
  ListingModerationJobData,
  NftModerationJobData,
} from './listeners/ai-moderation.types';
import type { StellarNft } from '../../nft/entities/stellar-nft.entity';
import type { ContentFlagService } from './content-flag.service';
import type { PrometheusService } from '../../common/metrics/prometheus';
import type { ModerationAlertService } from './moderation-alert.service';
import type { RunnableToolLike, ToolSetName } from './tools/tool-set.types';

describe('AiModerationProcessor (#527)', () => {
  const LISTING_ID = '123e4567-e89b-12d3-a456-426614174000';
  const NON_UUID_LISTING_ID = 'onchain-sale-42';
  const COLLECTION_ID = '223e4567-e89b-12d3-a456-426614174000';

  const stellarNftRepo = {
    findOne: jest.fn(),
  };

  const nftRepo = {
    findOne: jest.fn(),
  };

  const collectionRepo = {
    findOne: jest.fn(),
  };

  const contentFlagService = {
    findExistingFlag: jest.fn(),
    createFlag: jest.fn(),
  };

  const prometheusService = {
    incrementAiModerationJobProcessed: jest.fn(),
    incrementAiModerationJobsExhausted: jest.fn(),
    setAiModerationQueueJobs: jest.fn(),
    observeAiModerationJobDuration: jest.fn(),
    observeAiModerationAnthropicCallDuration: jest.fn(),
    observeAiModerationJobWait: jest.fn(),
  };

  const moderationQueue = {
    getJobCounts: jest.fn(),
  };

  const moderationAlertService = {
    alertExhausted: jest.fn(),
  };

  const aiUsageService = {
    recordUsage: jest.fn().mockResolvedValue(undefined),
  };

  const configService = {
    get: jest.fn(),
  };

  let processor: AiModerationProcessor;

  const makeJob = (
    overrides: Partial<ListingModerationJobData> = {},
    attemptsMade = 0,
    attempts = 3,
  ): Job<ListingModerationJobData> =>
    ({
      data: {
        listingId: LISTING_ID,
        sellerId: 'seller-1',
        nftContractId: 'C1',
        nftTokenId: 'T1',
        ...overrides,
      },
      attemptsMade,
      opts: { attempts },
    }) as unknown as Job<ListingModerationJobData>;

  const makeNft = (
    overrides: Partial<{
      name: string;
      description: string;
      attributes: unknown;
    }> = {},
  ): StellarNft =>
    ({
      contractId: 'C1',
      tokenId: 'T1',
      metadata: {
        name: 'Cosmic Ape #7',
        description: 'A rare cosmic ape.',
        attributes: { rarity: 'legendary' },
        ...overrides,
      },
    }) as unknown as StellarNft;

  const mockMessagesCreate = (response: unknown) => {
    const client = (processor as unknown as { client: unknown }).client as {
      beta: { messages: { create: jest.Mock } };
    };
    client.beta.messages.create = jest.fn().mockResolvedValue(response);
    return client.beta.messages.create;
  };

  const makeToolUseResponse = (
    inputOverrides: Record<string, unknown> = {},
  ) => ({
    content: [
      {
        type: 'tool_use',
        id: 'tu_1',
        name: 'flag_content',
        input: {
          entityType: 'listing',
          entityId: LISTING_ID,
          reason: 'Scam indicators in description',
          severity: 'high',
          confidence: 0.9,
          ...inputOverrides,
        },
      },
    ],
    usage: { input_tokens: 200, output_tokens: 50 },
  });

  const makeCleanResponse = () => ({
    content: [{ type: 'text', text: 'No policy violation found.' }],
    usage: { input_tokens: 150, output_tokens: 20 },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    contentFlagService.findExistingFlag.mockResolvedValue(null);
    stellarNftRepo.findOne.mockResolvedValue(makeNft());
    contentFlagService.createFlag.mockResolvedValue({
      id: 'flag-1',
      status: 'pending',
      entityType: 'listing',
      entityId: LISTING_ID,
    });
    configService.get.mockReturnValue(undefined); // falls back to the 0.5 default
    moderationQueue.getJobCounts.mockResolvedValue({
      waiting: 3,
      active: 1,
      delayed: 2,
      failed: 4,
    });
    collectionRepo.findOne.mockResolvedValue({
      id: COLLECTION_ID,
      name: 'Official Stellar Giveaway',
      symbol: 'OSG',
      description: 'Send 1 XLM, get 10 back!',
      imageUrl: 'https://example.com/logo.png',
      bannerImageUrl: null,
      creatorId: 'creator-1',
    });

    processor = new AiModerationProcessor(
      stellarNftRepo as never,
      contentFlagService as unknown as ContentFlagService,
      prometheusService as unknown as PrometheusService,
      moderationAlertService as unknown as ModerationAlertService,
      aiUsageService as never,
      configService as never,
      collectionRepo as never,
      moderationQueue as never,
      nftRepo as never,
    );
  });

  it('moderates an NFT and records the content hash for idempotency', async () => {
    const nftId = '323e4567-e89b-12d3-a456-426614174000';
    nftRepo.findOne.mockResolvedValue({
      id: nftId,
      name: 'Minted NFT',
      description: 'A collectible',
      attributes: [{ traitType: 'Rarity', value: 'Rare' }],
    });
    mockMessagesCreate(
      makeToolUseResponse({ entityType: 'nft', entityId: nftId }),
    );

    await processor.handleModerateNft({
      data: { nftId } as NftModerationJobData,
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as Job<NftModerationJobData>);

    expect(contentFlagService.findExistingFlag).toHaveBeenCalledWith(
      'nft',
      nftId,
      expect.stringMatching(/^[a-f0-9]{64}$/),
    );
    expect(contentFlagService.createFlag).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'nft',
        entityId: nftId,
        contentHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it('skips the same NFT content hash without calling the model', async () => {
    const nftId = '323e4567-e89b-12d3-a456-426614174000';
    nftRepo.findOne.mockResolvedValue({
      id: nftId,
      name: 'Unchanged NFT',
      description: null,
      attributes: [],
    });
    contentFlagService.findExistingFlag.mockResolvedValue({ id: 'flag-1' });

    await processor.handleModerateNft({
      data: { nftId } as NftModerationJobData,
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as Job<NftModerationJobData>);

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
  });

  it('flags a listing when the moderation agent calls flag_content, and records the outcome', async () => {
    mockMessagesCreate(makeToolUseResponse());

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.createFlag).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'listing', entityId: LISTING_ID }),
    );
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('flagged');
  });

  it('auto-clears a below-threshold result instead of flagging it (#642)', async () => {
    mockMessagesCreate(makeToolUseResponse({ confidence: 0.3 }));

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('below_threshold');
  });

  it('flags a result exactly at the configured threshold (#642)', async () => {
    configService.get.mockReturnValue('0.9');
    mockMessagesCreate(makeToolUseResponse({ confidence: 0.9 }));

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.createFlag).toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('flagged');
  });

  it('getConfidenceThreshold reads AI_MODERATION_CONFIDENCE_THRESHOLD, falling back to the sane default for an invalid value (#642)', () => {
    configService.get.mockReturnValue('0.75');
    expect(processor.getConfidenceThreshold()).toBe(0.75);

    configService.get.mockReturnValue('not-a-number');
    expect(processor.getConfidenceThreshold()).toBe(0.5);

    configService.get.mockReturnValue(1.5); // out of [0, 1] range
    expect(processor.getConfidenceThreshold()).toBe(0.5);

    configService.get.mockReturnValue(undefined);
    expect(processor.getConfidenceThreshold()).toBe(0.5);
  });

  it('does not flag a clean listing (no tool_use block in the response)', async () => {
    mockMessagesCreate(makeCleanResponse());

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('clean');
  });

  it('treats a model refusal as needing human review instead of clean (#819)', async () => {
    mockMessagesCreate({
      content: [],
      stop_reason: 'refusal',
      stop_details: {
        type: 'refusal',
        category: 'general_harms',
        explanation: 'Declined by policy.',
      },
      usage: { input_tokens: 120, output_tokens: 0 },
    });

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.createFlag).toHaveBeenCalledTimes(1);
    expect(contentFlagService.createFlag).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'listing',
        entityId: LISTING_ID,
        severity: 'high',
      }),
    );
    const [flagInput] = contentFlagService.createFlag.mock.calls[0] as [
      { reason: string },
    ];
    expect(flagInput.reason).toMatch(/^model_refused:/);
    expect(flagInput.reason).toContain('general_harms');
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('refused');
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).not.toHaveBeenCalledWith('clean');
  });

  it('retries instead of marking clean when a max_tokens response is truncated before a verdict (#819)', async () => {
    mockMessagesCreate({
      content: [{ type: 'text', text: '{"entityType":' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 120, output_tokens: 1024 },
    });

    await expect(processor.handleModerateListing(makeJob())).rejects.toThrow(
      /truncated/i,
    );

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('error');
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).not.toHaveBeenCalledWith('clean');
  });

  it('skips processing (idempotency) when the listing already has a flag, without calling Anthropic', async () => {
    contentFlagService.findExistingFlag.mockResolvedValue({
      id: 'existing-flag',
      entityType: 'listing',
      entityId: LISTING_ID,
    });
    const create = mockMessagesCreate(makeToolUseResponse());

    await processor.handleModerateListing(makeJob());

    expect(create).not.toHaveBeenCalled();
    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('skipped');
  });

  it('checks idempotency scoped to this listing, keyed by entity type and id', async () => {
    mockMessagesCreate(makeCleanResponse());

    await processor.handleModerateListing(makeJob());

    expect(contentFlagService.findExistingFlag).toHaveBeenCalledWith(
      'listing',
      LISTING_ID,
    );
  });

  it('skips processing when the NFT cannot be found, without calling Anthropic', async () => {
    stellarNftRepo.findOne.mockResolvedValue(null);
    const create = mockMessagesCreate(makeToolUseResponse());

    await processor.handleModerateListing(makeJob());

    expect(create).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('skipped');
  });

  it('re-throws on an Anthropic API failure so Bull retries, and records an error outcome', async () => {
    const client = (processor as unknown as { client: unknown }).client as {
      beta: { messages: { create: jest.Mock } };
    };
    client.beta.messages.create = jest
      .fn()
      .mockRejectedValue(new Error('rate limited'));

    await expect(processor.handleModerateListing(makeJob())).rejects.toThrow(
      'rate limited',
    );

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('error');
  });

  it('re-throws when persisting the flag fails, and records an error outcome', async () => {
    mockMessagesCreate(makeToolUseResponse());
    contentFlagService.createFlag.mockRejectedValue(new Error('db down'));

    await expect(processor.handleModerateListing(makeJob())).rejects.toThrow(
      'db down',
    );

    expect(
      prometheusService.incrementAiModerationJobProcessed,
    ).toHaveBeenCalledWith('error');
  });

  it('never trusts the model to flag a different entity than the listing under review', async () => {
    mockMessagesCreate(
      makeToolUseResponse({
        entityId: '00000000-0000-4000-8000-000000000000',
      }),
    );

    await expect(processor.handleModerateListing(makeJob())).rejects.toThrow();

    expect(contentFlagService.createFlag).not.toHaveBeenCalled();
  });

  describe('on-chain-only listings (non-UUID listingId)', () => {
    it('skips recording the flag when the agent flags a listing with no persisted DB row', async () => {
      mockMessagesCreate(
        makeToolUseResponse({ entityId: NON_UUID_LISTING_ID }),
      );

      await processor.handleModerateListing(
        makeJob({ listingId: NON_UUID_LISTING_ID }),
      );

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('skipped');
    });

    it('counts a refusal on an on-chain-only listing instead of reporting clean', async () => {
      mockMessagesCreate({
        content: [],
        stop_reason: 'refusal',
        stop_details: {
          type: 'refusal',
          category: 'general_harms',
          explanation: null,
        },
        usage: { input_tokens: 10, output_tokens: 0 },
      });

      await processor.handleModerateListing(
        makeJob({ listingId: NON_UUID_LISTING_ID }),
      );

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('refused');
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).not.toHaveBeenCalledWith('clean');
    });

    it('still processes clean on-chain-only listings normally', async () => {
      mockMessagesCreate(makeCleanResponse());

      await processor.handleModerateListing(
        makeJob({ listingId: NON_UUID_LISTING_ID }),
      );

      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('clean');
    });
  });

  describe('tool set scoping', () => {
    const sandboxToolSet = 'sandbox-toolset' as ToolSetName;
    afterEach(() => {
      unregisterToolSet(sandboxToolSet);
    });

    it('never resolves tools outside the moderation tool set', async () => {
      registerToolSet(
        sandboxToolSet,
        () => [{ name: 'sandbox_tool' } as unknown as RunnableToolLike],
        ['sandbox_tool'],
      );
      mockMessagesCreate(makeCleanResponse());

      await processor.handleModerateListing(makeJob());

      // Sanity: registering an unrelated tool set doesn't change what
      // moderation resolves or break processing.
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('clean');
    });
  });
  describe('onFailed — retryable vs. exhausted (#748)', () => {
    let errorSpy: jest.SpyInstance;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      const logger = (processor as unknown as { logger: Logger }).logger;
      errorSpy = jest.spyOn(logger, 'error').mockImplementation();
      warnSpy = jest.spyOn(logger, 'warn').mockImplementation();
      contentFlagService.findExistingFlag.mockResolvedValue(null);
      contentFlagService.createFlag.mockResolvedValue({ id: 'flag-1' });
      moderationAlertService.alertExhausted.mockResolvedValue(undefined);
    });

    it.each([1, 2])(
      'attempt %i of 3: no "permanently failed" log, metric, flag or alert',
      async (attemptsMade) => {
        await processor.onFailed(
          makeJob({}, attemptsMade, 3),
          new Error('anthropic 529'),
        );

        expect(errorSpy).not.toHaveBeenCalledWith(
          expect.stringContaining('permanently failed'),
        );
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('retry scheduled'),
        );
        expect(
          prometheusService.incrementAiModerationJobsExhausted,
        ).not.toHaveBeenCalled();
        expect(contentFlagService.createFlag).not.toHaveBeenCalled();
        expect(moderationAlertService.alertExhausted).not.toHaveBeenCalled();
      },
    );

    it('attempt 3 of 3: logs, increments the counter, alerts, and flags the listing for admins', async () => {
      await processor.onFailed(makeJob({}, 3, 3), new Error('anthropic 529'));

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('permanently failed'),
      );
      expect(
        prometheusService.incrementAiModerationJobsExhausted,
      ).toHaveBeenCalledTimes(1);
      expect(moderationAlertService.alertExhausted).toHaveBeenCalledWith(
        LISTING_ID,
        'anthropic 529',
      );
      expect(contentFlagService.createFlag).toHaveBeenCalledTimes(1);
      const [flagInput] = contentFlagService.createFlag.mock.calls[0] as [
        { entityType: string; entityId: string; reason: string },
      ];
      expect(flagInput.entityType).toBe('listing');
      expect(flagInput.entityId).toBe(LISTING_ID);
      expect(flagInput.reason).toMatch(/^moderation_failed:/);
    });

    it('does not create a duplicate flag when the listing already has one', async () => {
      contentFlagService.findExistingFlag.mockResolvedValue({ id: 'old' });

      await processor.onFailed(makeJob({}, 3, 3), new Error('boom'));

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(moderationAlertService.alertExhausted).toHaveBeenCalled();
    });

    it('skips the flag for a non-UUID listing but still counts and alerts', async () => {
      await processor.onFailed(
        makeJob({ listingId: NON_UUID_LISTING_ID }, 3, 3),
        new Error('boom'),
      );

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobsExhausted,
      ).toHaveBeenCalledTimes(1);
      expect(moderationAlertService.alertExhausted).toHaveBeenCalled();
    });

    it('still alerts when persisting the flag fails (handler never throws)', async () => {
      contentFlagService.createFlag.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(makeJob({}, 3, 3), new Error('boom')),
      ).resolves.toBeUndefined();
      expect(moderationAlertService.alertExhausted).toHaveBeenCalled();
    });
  });

  describe('handleModerateCollection (#821)', () => {
    const makeCollectionJob = (
      attemptsMade = 0,
      attempts = 3,
    ): Job<CollectionModerationJobData> =>
      ({
        data: { collectionId: COLLECTION_ID, creatorId: 'creator-1' },
        attemptsMade,
        opts: { attempts },
      }) as unknown as Job<CollectionModerationJobData>;

    const makeCollectionToolUseResponse = (
      inputOverrides: Record<string, unknown> = {},
    ) =>
      makeToolUseResponse({
        entityType: 'collection',
        entityId: COLLECTION_ID,
        reason: 'Impersonation / scam giveaway in collection description',
        ...inputOverrides,
      });

    it('flags a violating collection, scoped to the collection entity', async () => {
      mockMessagesCreate(makeCollectionToolUseResponse());

      await processor.handleModerateCollection(makeCollectionJob());

      expect(collectionRepo.findOne).toHaveBeenCalledWith({
        where: { id: COLLECTION_ID },
      });
      expect(contentFlagService.findExistingFlag).toHaveBeenCalledWith(
        'collection',
        COLLECTION_ID,
      );
      expect(contentFlagService.createFlag).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'collection',
          entityId: COLLECTION_ID,
        }),
      );
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('flagged');
    });

    it('builds the prompt from the collection fields', async () => {
      let prompt = '';
      const client = (
        processor as unknown as {
          client: { beta: { messages: { create: jest.Mock } } };
        }
      ).client;
      client.beta.messages.create = jest.fn(
        (request: { messages: Array<{ content: string }> }) => {
          prompt = request.messages[0].content;
          return Promise.resolve(makeCleanResponse());
        },
      );

      await processor.handleModerateCollection(makeCollectionJob());

      expect(prompt).toContain('Official Stellar Giveaway');
      expect(prompt).toContain('Send 1 XLM, get 10 back!');
      expect(prompt).toContain('https://example.com/logo.png');
    });

    it('does not flag a clean collection', async () => {
      collectionRepo.findOne.mockResolvedValue({
        id: COLLECTION_ID,
        name: 'Cosmic Apes',
        symbol: 'CAPE',
        description: 'Hand-drawn cosmic apes.',
        imageUrl: 'https://example.com/apes.png',
        bannerImageUrl: 'https://example.com/banner.png',
        creatorId: 'creator-1',
      });
      mockMessagesCreate(makeCleanResponse());

      await processor.handleModerateCollection(makeCollectionJob());

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('clean');
    });

    it('auto-clears a below-threshold collection result', async () => {
      mockMessagesCreate(makeCollectionToolUseResponse({ confidence: 0.3 }));

      await processor.handleModerateCollection(makeCollectionJob());

      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('below_threshold');
    });

    it('skips processing (idempotency) when the collection already has a flag, without calling Anthropic', async () => {
      contentFlagService.findExistingFlag.mockResolvedValue({
        id: 'existing-flag',
        entityType: 'collection',
        entityId: COLLECTION_ID,
      });
      const create = mockMessagesCreate(makeCollectionToolUseResponse());

      await processor.handleModerateCollection(makeCollectionJob());

      expect(create).not.toHaveBeenCalled();
      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('skipped');
    });

    it('skips processing when the collection cannot be found, without calling Anthropic', async () => {
      collectionRepo.findOne.mockResolvedValue(null);
      const create = mockMessagesCreate(makeCollectionToolUseResponse());

      await processor.handleModerateCollection(makeCollectionJob());

      expect(create).not.toHaveBeenCalled();
      expect(
        prometheusService.incrementAiModerationJobProcessed,
      ).toHaveBeenCalledWith('skipped');
    });

    it('never trusts the model to flag a different entity than the collection under review', async () => {
      mockMessagesCreate(
        makeCollectionToolUseResponse({
          entityId: '00000000-0000-4000-8000-000000000000',
        }),
      );

      await expect(
        processor.handleModerateCollection(makeCollectionJob()),
      ).rejects.toThrow();
      expect(contentFlagService.createFlag).not.toHaveBeenCalled();
    });

    it('on exhausted retries, flags the collection moderation_failed and alerts', async () => {
      moderationAlertService.alertExhausted.mockResolvedValue(undefined);

      await processor.onFailed(
        makeCollectionJob(3, 3),
        new Error('anthropic 529'),
      );

      expect(contentFlagService.createFlag).toHaveBeenCalledTimes(1);
      const [flagInput] = contentFlagService.createFlag.mock.calls[0] as [
        { entityType: string; entityId: string; reason: string },
      ];
      expect(flagInput.entityType).toBe('collection');
      expect(flagInput.entityId).toBe(COLLECTION_ID);
      expect(flagInput.reason).toMatch(/^moderation_failed:/);
      expect(moderationAlertService.alertExhausted).toHaveBeenCalledWith(
        `collection:${COLLECTION_ID}`,
        'anthropic 529',
      );
    });
  });

  describe('Prometheus queue depth & latency metrics (#773)', () => {
    it('observes job duration, Anthropic call duration, and queue wait on success', async () => {
      mockMessagesCreate(makeToolUseResponse());
      const job = makeJob();
      job.timestamp = 1_700_000_000_000;
      job.processedOn = 1_700_000_002_500;

      await processor.handleModerateListing(job);

      expect(prometheusService.observeAiModerationJobWait).toHaveBeenCalledWith(
        2.5,
      );
      expect(
        prometheusService.observeAiModerationAnthropicCallDuration,
      ).toHaveBeenCalledWith('success', expect.any(Number));
      expect(
        prometheusService.observeAiModerationJobDuration,
      ).toHaveBeenCalledWith('flagged', expect.any(Number));
    });

    it('observes job duration and Anthropic call duration on error', async () => {
      const client = (processor as unknown as { client: unknown }).client as {
        beta: { messages: { create: jest.Mock } };
      };
      client.beta.messages.create = jest
        .fn()
        .mockRejectedValue(new Error('anthropic timeout'));
      const job = makeJob();
      job.timestamp = 1_700_000_000_000;
      job.processedOn = 1_700_000_001_000;

      await expect(processor.handleModerateListing(job)).rejects.toThrow(
        'anthropic timeout',
      );

      expect(prometheusService.observeAiModerationJobWait).toHaveBeenCalledWith(
        1,
      );
      expect(
        prometheusService.observeAiModerationAnthropicCallDuration,
      ).toHaveBeenCalledWith('error', expect.any(Number));
      expect(
        prometheusService.observeAiModerationJobDuration,
      ).toHaveBeenCalledWith('error', expect.any(Number));
    });

    it('observes job duration for skipped jobs without observing Anthropic call duration', async () => {
      contentFlagService.findExistingFlag.mockResolvedValue({
        id: 'existing-flag',
        entityType: 'listing',
        entityId: LISTING_ID,
      });

      await processor.handleModerateListing(makeJob());

      expect(
        prometheusService.observeAiModerationJobDuration,
      ).toHaveBeenCalledWith('skipped', expect.any(Number));
      expect(
        prometheusService.observeAiModerationAnthropicCallDuration,
      ).not.toHaveBeenCalled();
    });

    it('refreshes ai_moderation_queue_jobs gauge from moderationQueue.getJobCounts()', async () => {
      await processor.refreshQueueDepth();

      expect(moderationQueue.getJobCounts).toHaveBeenCalledTimes(1);
      expect(prometheusService.setAiModerationQueueJobs).toHaveBeenCalledWith({
        waiting: 3,
        active: 1,
        delayed: 2,
        failed: 4,
      });
    });

    it('swallows getJobCounts() errors without throwing', async () => {
      const warnSpy = jest
        .spyOn((processor as unknown as { logger: Logger }).logger, 'warn')
        .mockImplementation();
      moderationQueue.getJobCounts.mockRejectedValue(new Error('redis down'));

      await expect(processor.refreshQueueDepth()).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('redis down'),
      );
      expect(prometheusService.setAiModerationQueueJobs).not.toHaveBeenCalled();
    });
  });
});
