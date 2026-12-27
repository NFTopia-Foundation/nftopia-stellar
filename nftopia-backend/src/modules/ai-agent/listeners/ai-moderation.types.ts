export const AI_MODERATION_QUEUE_NAME = 'ai-moderation';
export const MODERATE_LISTING_JOB = 'moderate-listing';
export const MODERATE_COLLECTION_JOB = 'moderate-collection';
export const MODERATE_NFT_JOB = 'moderate-nft';

/** Payload of the `listing.created` event, emitted by ListingService.create. */
export interface ListingCreatedEvent {
  listingId: string;
  sellerId: string;
  nftContractId: string;
  nftTokenId: string;
}

/**
 * Payload of the `collection.created` / `collection.updated` events,
 * emitted by CollectionService (#821). Only the id travels on the event:
 * the processor re-reads the collection row at job time, so it always
 * moderates the latest name/description/images rather than a stale
 * snapshot captured when the event fired.
 */
export interface CollectionModerationEvent {
  collectionId: string;
  creatorId: string | null;
}

/** Payload emitted when an NFT is minted or its moderated metadata changes. */
export interface NftModerationEvent {
  nftId: string;
}

/** Job data for a `moderate-listing` job on the `ai-moderation` queue. */
export type ListingModerationJobData = ListingCreatedEvent;

/** Job data for a `moderate-collection` job on the `ai-moderation` queue. */
export type CollectionModerationJobData = CollectionModerationEvent;
/** Job data for a `moderate-nft` job on the `ai-moderation` queue. */
export type NftModerationJobData = NftModerationEvent;

/** Any job data enqueued on the `ai-moderation` queue. */
export type AiModerationJobData =
  | ListingModerationJobData
  | CollectionModerationJobData
  | NftModerationJobData;
