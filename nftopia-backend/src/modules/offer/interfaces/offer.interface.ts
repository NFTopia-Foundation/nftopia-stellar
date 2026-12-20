export enum OfferStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
  /** The owner proposed a different price (#814); see Offer.parentOfferId
   * on the new offer this status points away from. */
  COUNTERED = 'COUNTERED',
}
