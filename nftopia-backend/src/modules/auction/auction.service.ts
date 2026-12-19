import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Equal, In, LessThan, Repository, DataSource } from 'typeorm';
import { Auction } from './entities/auction.entity';
import { Bid } from './entities/bid.entity';
import { CreateAuctionDto } from './dto/create-auction.dto';
import { PlaceBidDto } from './dto/place-bid.dto';
import { AuctionQueryDto } from './dto/auction-query.dto';
import { GetBidsQueryDto } from './dto/get-bids-query.dto';
import { AuctionStatus, BidPageResult } from './interfaces/auction.interface';
import { Cron, CronExpression } from '@nestjs/schedule';
import { StellarNft } from '../../nft/entities/stellar-nft.entity';
import { User } from '../../users/user.entity';
import { ConfigService } from '@nestjs/config';
import { MarketplaceSettlementClient } from '../stellar/marketplace-settlement.client';
import { TransactionService } from '../transaction/transaction.service';
import { TransactionState } from '../transaction/enums/transaction-state.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { extendAuctionForLastMinuteBid } from './anti-sniping';

const DEFAULT_BIDS_PAGE_SIZE = 20;
const MAX_BIDS_PAGE_SIZE = 100;

interface BidsCursor {
  createdAt: Date;
  id: string;
}

function encodeBidsCursor(bid: Pick<Bid, 'createdAt' | 'id'>): string {
  return Buffer.from(
    JSON.stringify({ createdAt: bid.createdAt.toISOString(), id: bid.id }),
  ).toString('base64url');
}

function decodeBidsCursor(cursor: string): BidsCursor {
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as { createdAt: string; id: string };
    return { createdAt: new Date(decoded.createdAt), id: decoded.id };
  } catch {
    throw new BadRequestException('Invalid bids pagination cursor');
  }
}

@Injectable()
export class AuctionService {
  private readonly logger = new Logger(AuctionService.name);

  constructor(
    @InjectRepository(Auction)
    private readonly auctionRepo: Repository<Auction>,
    @InjectRepository(Bid)
    private readonly bidRepo: Repository<Bid>,
    @InjectRepository(StellarNft)
    private readonly nftRepo: Repository<StellarNft>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly configService: ConfigService,
    private readonly settlementClient: MarketplaceSettlementClient,
    private readonly transactionService: TransactionService,
    private readonly notificationsService: NotificationsService,
    private readonly dataSource: DataSource,
  ) {}

  async create(createDto: CreateAuctionDto, sellerId: string) {
    const enableOnchain = this.configService.get<boolean>(
      'ENABLE_ONCHAIN_SETTLEMENT',
    );
    if (enableOnchain) {
      // Only allow 'english' or 'dutch' for auctionType
      const auctionType: 'english' | 'dutch' =
        createDto.auctionType === 'dutch' ? 'dutch' : 'english';
      const params = {
        seller: sellerId,
        nftContract: createDto.nftContractId,
        tokenId: createDto.nftTokenId,
        startPrice: String(createDto.startPrice),
        reservePrice: String(createDto.reservePrice),
        currency: createDto.currency || 'XLM',
        auctionType,
        durationSeconds:
          createDto.endTime && createDto.startTime
            ? Math.floor(
                (new Date(createDto.endTime).getTime() -
                  new Date(createDto.startTime).getTime()) /
                  1000,
              )
            : 0,
      };
      const auctionId = await this.settlementClient.createAuction(params);
      return { success: true, auctionId };
    }

    // Legacy DB logic
    const {
      nftContractId,
      nftTokenId,
      startPrice,
      reservePrice,
      startTime,
      endTime,
      minBidIncrementPct,
    } = createDto;

    // Prevent duplicate active auctions for same NFT
    const existing = await this.auctionRepo.findOne({
      where: { nftContractId, nftTokenId, status: AuctionStatus.ACTIVE },
    });
    if (existing)
      throw new BadRequestException('NFT already in active auction');

    // Ensure NFT exists
    const nft = await this.nftRepo.findOne({
      where: { contractId: nftContractId, tokenId: nftTokenId },
    });
    if (!nft) throw new NotFoundException('NFT not found');

    const now = new Date();
    const auction = this.auctionRepo.create({
      nftContractId,
      nftTokenId,
      sellerId,
      startPrice,
      currentPrice: startPrice,
      reservePrice,
      startTime: startTime ? new Date(startTime) : now,
      endTime: new Date(endTime),
      status: AuctionStatus.ACTIVE,
      minBidIncrementPct: minBidIncrementPct ?? null,
    });

    return this.auctionRepo.save(auction);
  }

  async findAll(query: AuctionQueryDto) {
    const qb = this.auctionRepo.createQueryBuilder('a');
    if (query.status)
      qb.andWhere('a.status = :status', { status: query.status });
    if (query.sellerId)
      qb.andWhere('a.sellerId = :sellerId', { sellerId: query.sellerId });
    if (query.nftContractId)
      qb.andWhere('a.nftContractId = :nftContractId', {
        nftContractId: query.nftContractId,
      });
    if (query.nftTokenId)
      qb.andWhere('a.nftTokenId = :nftTokenId', {
        nftTokenId: query.nftTokenId,
      });

    // Active auctions should be non-expired
    if (query.status === AuctionStatus.ACTIVE || !query.status) {
      qb.andWhere('a.endTime > :now', { now: new Date() });
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    qb.skip((page - 1) * limit).take(limit);

    return qb.getMany();
  }

  async findOne(id: string) {
    const auction = await this.auctionRepo.findOne({ where: { id } });
    if (!auction) throw new NotFoundException('Auction not found');
    return auction;
  }

  async findByIds(ids: string[]): Promise<Auction[]> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!uniqueIds.length) {
      return [];
    }

    return this.auctionRepo.find({ where: { id: In(uniqueIds) } });
  }

  async findByNFTIds(nftIds: string[]): Promise<Auction[]> {
    const uniqueNftIds = [...new Set(nftIds.filter(Boolean))];
    if (!uniqueNftIds.length) {
      return [];
    }

    const parsed = uniqueNftIds
      .map((nftId) => {
        const [contractId, tokenId] = nftId.split(':');
        if (!contractId || !tokenId) {
          return null;
        }

        return { contractId, tokenId };
      })
      .filter(
        (value): value is { contractId: string; tokenId: string } =>
          value !== null,
      );

    if (!parsed.length) {
      return [];
    }

    const qb = this.auctionRepo
      .createQueryBuilder('a')
      .where(
        new Brackets((where) => {
          parsed.forEach(({ contractId, tokenId }, index) => {
            where.orWhere(
              `(a.nftContractId = :contractId${index} AND a.nftTokenId = :tokenId${index})`,
              {
                [`contractId${index}`]: contractId,
                [`tokenId${index}`]: tokenId,
              },
            );
          });
        }),
      )
      .andWhere('a.status = :status', { status: AuctionStatus.ACTIVE })
      .andWhere('a.endTime > :now', { now: new Date() });

    return qb.getMany();
  }

  async getBids(
    auctionId: string,
    query: GetBidsQueryDto = {},
  ): Promise<BidPageResult<Bid>> {
    const limit = Math.min(
      query.limit ?? DEFAULT_BIDS_PAGE_SIZE,
      MAX_BIDS_PAGE_SIZE,
    );
    const cursor = query.cursor ? decodeBidsCursor(query.cursor) : undefined;

    const where = cursor
      ? [
          { auctionId, createdAt: LessThan(cursor.createdAt) },
          {
            auctionId,
            createdAt: Equal(cursor.createdAt),
            id: LessThan(cursor.id),
          },
        ]
      : { auctionId };

    const rows = await this.bidRepo.find({
      where,
      order: { createdAt: 'DESC', id: 'DESC' },
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? encodeBidsCursor(last) : undefined;

    return { items, nextCursor };
  }

  /**
   * Concurrency & Locking Strategy for `placeBid`:
   *
   * To prevent the classic read-then-write race condition when multiple bidders submit
   * bids simultaneously, the off-chain bidding path executes within an atomic database
   * transaction managed via `this.dataSource.transaction`.
   *
   * 1. A row-level pessimistic write lock (`SELECT ... FOR UPDATE` via `{ mode: 'pessimistic_write' }`)
   *    is acquired on the target `Auction` row.
   * 2. Any concurrent bidders attempting to bid on the same auction will block waiting for the lock.
   * 3. Once acquired, the locked auction row is re-read with the latest committed `currentPrice`
   *    and auction status/expiry.
   * 4. Validation verifies that the auction is ACTIVE, not expired, and that `dto.amount > Number(auction.currentPrice)`.
   * 5. The new `Bid` record is created and persisted, and the `Auction` entity's `currentPrice`
   *    (and any last-minute anti-sniping extension) are updated atomically in the same transaction.
   * 6. Upon transaction commit, the lock is released, allowing subsequent bids to evaluate against
   *    the updated `currentPrice` and fail if their bid is now lower than or equal to the accepted bid.
   */
  async placeBid(auctionId: string, bidderId: string, dto: PlaceBidDto) {
    const enableOnchain = this.configService.get<boolean>(
      'ENABLE_ONCHAIN_SETTLEMENT',
    );
    if (enableOnchain) {
      // On-chain: call contract to place bid
      const result = await this.settlementClient.placeBid(
        Number(auctionId),
        bidderId,
        String(dto.amount),
      );
      return { success: true, result };
    }

    let extended = false;
    let savedAuction: Auction | undefined;

    const bid = await this.dataSource.transaction(async (manager) => {
      // Row-level pessimistic write lock on the target auction row
      const auction = await manager.findOne(Auction, {
        where: { id: auctionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!auction) throw new NotFoundException('Auction not found');
      if (auction.status !== AuctionStatus.ACTIVE)
        throw new BadRequestException('Auction is not active');
      const now = Date.now();
      const endTime = new Date(auction.endTime).getTime();
      if (endTime <= now) {
        throw new BadRequestException('Auction expired');
      }
      if (!auction.sellerId) {
        throw new BadRequestException('Auction seller is no longer available');
      }

      const amount = dto.amount;
      if (amount <= Number(auction.currentPrice))
        throw new BadRequestException('Bid must be greater than current price');

      const newBid = manager.create(Bid, { auctionId, bidderId, amount });
      const persistedBid = await manager.save(Bid, newBid);

      auction.currentPrice = amount;
      extended = extendAuctionForLastMinuteBid(
        auction,
        this.configService,
        now,
      );
      savedAuction = await manager.save(Auction, auction);

      return persistedBid;
    });

    if (extended && savedAuction) {
      this.notificationsService.broadcastAuctionExtended(auctionId, {
        endTime: savedAuction.endTime.toISOString(),
        extensionCount: savedAuction.extensionCount,
      });
    }

    return bid;
  }

  async cancelAuction(auctionId: string, callerId: string) {
    const auction = await this.findOne(auctionId);
    if (auction.sellerId !== callerId)
      throw new ForbiddenException('Only seller can cancel');
    if (auction.status !== AuctionStatus.ACTIVE)
      throw new BadRequestException('Auction not active');

    auction.status = AuctionStatus.CANCELLED;
    return this.auctionRepo.save(auction);
  }

  async settleAuction(auctionId: string, callerId?: string) {
    const auction = await this.findOne(auctionId);
    if (auction.status !== AuctionStatus.ACTIVE)
      throw new BadRequestException('Auction not active');
    if (!auction.sellerId) {
      throw new BadRequestException('Auction seller is no longer available');
    }
    const now = new Date();
    if (
      now < new Date(auction.endTime) &&
      callerId &&
      callerId !== auction.sellerId
    ) {
      throw new ForbiddenException(
        'Only seller or admin can settle before end',
      );
    }

    const highest = await this.bidRepo.findOne({
      where: { auctionId },
      order: { amount: 'DESC' },
    });

    if (!highest) {
      // No bids — mark completed
      auction.status = AuctionStatus.COMPLETED;
      await this.auctionRepo.save(auction);
      return { settled: false, reason: 'No bids' };
    }

    if (!highest.bidderId) {
      auction.status = AuctionStatus.COMPLETED;
      await this.auctionRepo.save(auction);
      return {
        settled: false,
        reason: 'Winning bidder account is no longer available',
      };
    }

    // Reserve enforcement
    if (
      auction.reservePrice &&
      Number(highest.amount) < Number(auction.reservePrice)
    ) {
      auction.status = AuctionStatus.COMPLETED;
      await this.auctionRepo.save(auction);
      return { settled: false, reason: 'Reserve not met' };
    }

    const transaction =
      await this.transactionService.createAndExecuteAuctionSettlement(
        auctionId,
        highest.bidderId,
        Number(highest.amount),
      );

    auction.winnerId = highest.bidderId;
    auction.currentPrice = highest.amount;
    auction.status =
      transaction.state === TransactionState.COMPLETED
        ? AuctionStatus.SETTLED
        : AuctionStatus.COMPLETED;
    await this.auctionRepo.save(auction);

    await this.notifyAuctionWon(
      auction,
      highest.bidderId,
      Number(highest.amount),
    );

    return {
      settled: transaction.state === TransactionState.COMPLETED,
      winner: highest.bidderId,
      amount: highest.amount,
      transactionId: transaction.id,
      transactionState: transaction.state,
    };
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async handleExpiredAuctions() {
    this.logger.debug('Checking for expired auctions to settle');
    const now = new Date();
    const expired = await this.auctionRepo
      .createQueryBuilder('a')
      .where('a.status = :status', { status: AuctionStatus.ACTIVE })
      .andWhere('a.endTime <= :now', { now })
      .getMany();
    for (const a of expired) {
      try {
        await this.settleAuction(a.id);
      } catch (e) {
        this.logger.error(
          `Failed to settle auction ${a.id}: ${(e as Error).message}`,
        );
      }
    }
  }

  /**
   * Notify the winning bidder that they won — real-time toast plus an
   * email fallback. Failures here must never fail the settlement itself.
   */
  private async notifyAuctionWon(
    auction: Auction,
    winnerId: string,
    amount: number,
  ): Promise<void> {
    try {
      const winner = await this.userRepo.findOne({ where: { id: winnerId } });
      if (!winner) {
        return;
      }

      const nft = await this.nftRepo.findOne({
        where: {
          contractId: auction.nftContractId,
          tokenId: auction.nftTokenId,
        },
      });
      const nftName = nft?.metadata?.name || `NFT ${auction.nftTokenId}`;

      this.notificationsService.notifyUser(
        winnerId,
        'auction.won',
        'You Won!',
        `You won the auction for ${nftName} at ${amount} XLM`,
        { auctionId: auction.id, nftName, amount },
      );

      if (winner.email) {
        await this.notificationsService.notifyAuctionWonByEmail(
          winner.email,
          auction.id,
          nftName,
          winner.username ?? undefined,
        );
      }
    } catch (err) {
      this.logger.error(
        `Failed to notify auction winner for auction ${auction.id}: ${(err as Error).message}`,
      );
    }
  }
}
