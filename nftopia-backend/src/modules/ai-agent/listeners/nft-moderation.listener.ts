import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';
import {
  AI_MODERATION_QUEUE_NAME,
  MODERATE_NFT_JOB,
  type NftModerationEvent,
} from './ai-moderation.types';
import { MODERATION_JOB_OPTIONS } from './listing-created.listener';

/** Enqueues NFT moderation without making mint/update requests wait on AI. */
@Injectable()
export class NftModerationListener {
  private readonly logger = new Logger(NftModerationListener.name);

  constructor(
    @InjectQueue(AI_MODERATION_QUEUE_NAME)
    private readonly moderationQueue: Queue<NftModerationEvent>,
  ) {}

  @OnEvent('nft.minted')
  async handleNftMinted(event: NftModerationEvent): Promise<void> {
    await this.enqueue(event);
  }

  @OnEvent('nft.metadata.updated')
  async handleNftMetadataUpdated(event: NftModerationEvent): Promise<void> {
    await this.enqueue(event);
  }

  private async enqueue(event: NftModerationEvent): Promise<void> {
    try {
      await this.moderationQueue.add(
        MODERATE_NFT_JOB,
        event,
        MODERATION_JOB_OPTIONS,
      );
    } catch (err) {
      // The NFT is already persisted; a transient queue failure must not make
      // the write fail. Bull's retry/DLQ monitoring handles subsequent recovery.
      this.logger.error(
        `Failed to enqueue moderation job for nft=${event.nftId}: ${(err as Error).message}`,
      );
    }
  }
}
