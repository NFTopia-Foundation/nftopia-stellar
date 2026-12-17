import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import {
  AI_MODERATION_QUEUE_NAME,
  MODERATE_COLLECTION_JOB,
} from './ai-moderation.types';
import type { CollectionModerationEvent } from './ai-moderation.types';
import { MODERATION_JOB_OPTIONS } from './listing-created.listener';

/**
 * Reacts to `collection.created` / `collection.updated` (#821) by
 * enqueuing a moderation job — deliberately doesn't call the AI agent
 * inline, so a slow or unavailable moderation agent never blocks the
 * event handler. AiModerationProcessor consumes this queue. Same
 * retry/backoff options as listings: each attempt costs a real
 * Anthropic API call.
 */
@Injectable()
export class CollectionModerationListener {
  private readonly logger = new Logger(CollectionModerationListener.name);

  constructor(
    @InjectQueue(AI_MODERATION_QUEUE_NAME)
    private readonly moderationQueue: Queue<CollectionModerationEvent>,
  ) {}

  @OnEvent('collection.created')
  async handleCollectionCreated(
    event: CollectionModerationEvent,
  ): Promise<void> {
    await this.enqueue(event);
  }

  @OnEvent('collection.updated')
  async handleCollectionUpdated(
    event: CollectionModerationEvent,
  ): Promise<void> {
    await this.enqueue(event);
  }

  private async enqueue(event: CollectionModerationEvent): Promise<void> {
    try {
      await this.moderationQueue.add(
        MODERATE_COLLECTION_JOB,
        event,
        MODERATION_JOB_OPTIONS,
      );
    } catch (err) {
      // Swallow: a failed enqueue must never surface back to whoever
      // created/updated the collection — it's already been persisted.
      this.logger.error(
        `Failed to enqueue moderation job for collection=${event.collectionId}: ${(err as Error).message}`,
      );
    }
  }
}
