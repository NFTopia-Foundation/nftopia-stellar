import { CollectionModerationListener } from './collection-moderation.listener';
import { MODERATE_COLLECTION_JOB } from './ai-moderation.types';
import type { CollectionModerationEvent } from './ai-moderation.types';

describe('CollectionModerationListener (#821)', () => {
  let listener: CollectionModerationListener;
  const moderationQueue = { add: jest.fn() };

  const event: CollectionModerationEvent = {
    collectionId: 'collection-1',
    creatorId: 'creator-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    listener = new CollectionModerationListener(moderationQueue as never);
  });

  it.each([
    ['created', 'handleCollectionCreated'],
    ['updated', 'handleCollectionUpdated'],
  ] as const)(
    'enqueues a moderate-collection job on collection.%s with the listing retry/backoff options',
    async (_label, method) => {
      moderationQueue.add.mockResolvedValue({ id: 'job-1' });

      await listener[method](event);

      expect(moderationQueue.add).toHaveBeenCalledWith(
        MODERATE_COLLECTION_JOB,
        event,
        expect.objectContaining({
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: false,
        }),
      );
    },
  );

  it('does not throw when the queue add rejects', async () => {
    moderationQueue.add.mockRejectedValue(new Error('redis unavailable'));

    await expect(
      listener.handleCollectionCreated(event),
    ).resolves.toBeUndefined();
    await expect(
      listener.handleCollectionUpdated(event),
    ).resolves.toBeUndefined();
  });
});
