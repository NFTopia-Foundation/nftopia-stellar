import type { Queue } from 'bull';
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
    listener = new CollectionModerationListener(
      moderationQueue as unknown as Queue<CollectionModerationEvent>,
    );
  });

  it('enqueues a moderate-collection job on collection.created with the listing retry/backoff options', async () => {
    moderationQueue.add.mockResolvedValue({ id: 'job-1' });

    await listener.handleCollectionCreated(event);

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
  });

  it('enqueues a moderate-collection job on collection.updated with the listing retry/backoff options', async () => {
    moderationQueue.add.mockResolvedValue({ id: 'job-1' });

    await listener.handleCollectionUpdated(event);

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
  });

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
