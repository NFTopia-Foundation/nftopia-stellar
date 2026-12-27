import { NftModerationListener } from './nft-moderation.listener';
import { MODERATE_NFT_JOB } from './ai-moderation.types';

describe('NftModerationListener', () => {
  const moderationQueue = { add: jest.fn() };
  const event = { nftId: '123e4567-e89b-12d3-a456-426614174000' };

  beforeEach(() => jest.clearAllMocks());

  it('enqueues mint moderation jobs', async () => {
    moderationQueue.add.mockResolvedValue({ id: 'job-1' });
    await new NftModerationListener(moderationQueue as never).handleNftMinted(
      event,
    );
    expect(moderationQueue.add).toHaveBeenCalledWith(
      MODERATE_NFT_JOB,
      event,
      expect.objectContaining({ attempts: 3 }),
    );
  });

  it('enqueues metadata updates and swallows queue failures', async () => {
    moderationQueue.add.mockRejectedValue(new Error('redis unavailable'));
    await expect(
      new NftModerationListener(
        moderationQueue as never,
      ).handleNftMetadataUpdated(event),
    ).resolves.toBeUndefined();
  });
});
