import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import type { Cache } from 'cache-manager';
import { Transaction } from './entities/transaction.entity';
import {
  CreateTransactionDto,
  TransactionOperationDto,
} from './dto/create-transaction.dto';
import { ExecuteTransactionDto } from './dto/execute-transaction.dto';
import { CancelTransactionDto } from './dto/cancel-transaction.dto';
import { RecoverTransactionDto } from './dto/recover-transaction.dto';
import {
  BatchCreateTransactionBlueprintDto,
  BatchCreateTransactionsDto,
} from './dto/batch-create-transactions.dto';
import { BatchExecuteTransactionsDto } from './dto/batch-execute-transactions.dto';
import { TransactionQueryDto } from './dto/transaction-query.dto';
import { TransactionState } from './enums/transaction-state.enum';
import { TransactionContractClient } from '../stellar/transaction-contract.client';
import { Listing } from '../listing/entities/listing.entity';
import { ListingStatus } from '../listing/interfaces/listing.interface';
import { Auction } from '../auction/entities/auction.entity';
import { AuctionStatus } from '../auction/interfaces/auction.interface';
import { StellarNft } from '../../nft/entities/stellar-nft.entity';
import { Nft } from '../nft/entities/nft.entity';
import { StorageService } from '../../storage/storage.service';
import { NftService } from '../nft/nft.service';
import { UsersService } from '../../users/users.service';
import { UserRole } from '../../common/enums/user-role.enum';
import {
  PaymentMethod,
  OFFCHAIN_PAYMENT_METHODS,
} from '../payment/enums/payment-method.enum';
import { TransactionRetryQueueService } from './transaction-retry-queue.service';
import { TransactionRetryStatus } from './interfaces/transaction-retry.interface';

type ContractExecutionResult = {
  status?: unknown;
  gasUsed?: unknown;
  totalCost?: unknown;
  operationResults?: unknown;
  error?: unknown;
};

export interface BatchExecuteResultItem {
  id: number;
  state: TransactionState;
  errorReason?: string;
}

export const DEFAULT_GAS_ESTIMATE_TTL_SECONDS = 30;

export interface CachedGasEstimate {
  estimatedGas: number;
  cachedAt: string;
  expiresAt: string;
}

export interface GasEstimateResult {
  id: number;
  contractTxId: string;
  estimatedGas: number;
  cachedAt: string;
  expiresAt: string;
}

@Injectable()
export class TransactionService {
  private readonly logger = new Logger(TransactionService.name);

  constructor(
    @InjectRepository(Transaction)
    private readonly transactionRepo: Repository<Transaction>,
    @InjectRepository(Listing)
    private readonly listingRepo: Repository<Listing>,
    @InjectRepository(Auction)
    private readonly auctionRepo: Repository<Auction>,
    @InjectRepository(StellarNft)
    private readonly stellarNftRepo: Repository<StellarNft>,
    @InjectRepository(Nft)
    private readonly nftRepo: Repository<Nft>,
    private readonly txContract: TransactionContractClient,
    private readonly usersService: UsersService,
    private readonly nftService: NftService,
    private readonly storageService: StorageService,
    private readonly configService: ConfigService,
    private readonly retryQueueService: TransactionRetryQueueService,
    @Inject(CACHE_MANAGER)
    private readonly cacheManager: Cache,
  ) {}

  async createAndExecutePurchase(
    buyerId: string,
    dto: CreateTransactionDto,
  ): Promise<Transaction> {
    if (buyerId === dto.sellerId) {
      throw new BadRequestException('Buyer and seller cannot be the same user');
    }

    const metadata = {
      ...(dto.metadata || {}),
      listingId: dto.listingId,
      auctionId: dto.auctionId,
      nftId: dto.nftId,
      buyerId,
      sellerId: dto.sellerId,
      paymentMethod: dto.paymentMethod || PaymentMethod.XLM,
      tokenAddress: dto.tokenAddress,
    };
    const operations = this.buildOperations(dto.operations);

    let contractTxId: number;
    try {
      contractTxId = await this.txContract.createTransaction(
        buyerId,
        metadata,
        operations,
      );

      for (const operation of operations) {
        await this.txContract.addOperation(contractTxId, operation);
      }
    } catch (error) {
      throw this.mapContractError(error);
    }

    const transaction = this.transactionRepo.create({
      contractTxId: String(contractTxId),
      buyerId,
      sellerId: dto.sellerId,
      nftId: dto.nftId,
      nftContractId: dto.nftContractId,
      nftTokenId: dto.nftTokenId,
      amount: dto.amount.toString(),
      currency: dto.currency || 'XLM',
      state: TransactionState.PENDING,
      contractState: 'pending',
      createdAt: this.getLedgerTimestamp(),
      metadata,
    });

    const saved = await this.transactionRepo.save(transaction);

    try {
      const executed = await this.execute(saved.id, buyerId, {
        maxGas: this.getGasCeiling(),
        config: { auto: true },
      });
      await this.invalidateCaches(executed);
      return executed;
    } catch (error) {
      this.logger.warn(
        `Transaction ${saved.id} execution failed after creation: ${(error as Error).message}`,
      );
      const fallback = await this.findById(saved.id, buyerId);
      await this.invalidateCaches(fallback);
      return fallback;
    }
  }

  async createAndExecuteListingPurchase(
    listingId: string,
    buyerId: string,
    maxGas?: number,
  ): Promise<Transaction> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    if (listing.status !== 'ACTIVE') {
      throw new ConflictException('Listing is not active');
    }

    return this.createAndExecutePurchase(buyerId, {
      sellerId: listing.sellerId,
      nftContractId: listing.nftContractId,
      nftTokenId: listing.nftTokenId,
      amount: Number(listing.price),
      currency: listing.currency || 'XLM',
      listingId,
      paymentMethod: PaymentMethod.XLM,
      metadata: { source: 'listing', maxGas },
    });
  }

  async createAndExecuteAuctionSettlement(
    auctionId: string,
    buyerId: string,
    amount: number,
    maxGas?: number,
  ): Promise<Transaction> {
    const auction = await this.auctionRepo.findOne({
      where: { id: auctionId },
    });
    if (!auction) {
      throw new NotFoundException('Auction not found');
    }
    if (!auction.sellerId) {
      throw new BadRequestException('Auction seller is no longer available');
    }

    return this.createAndExecutePurchase(buyerId, {
      sellerId: auction.sellerId,
      nftContractId: auction.nftContractId,
      nftTokenId: auction.nftTokenId,
      amount,
      currency: 'XLM',
      auctionId,
      paymentMethod: PaymentMethod.XLM,
      metadata: { source: 'auction', maxGas },
    });
  }

  /**
   * Execute a transaction with queue-based retry on failure
   * Enhanced version that enqueues failed transactions for retry
   */
  async executeWithRetry(
    id: number,
    callerId: string,
    dto: ExecuteTransactionDto,
  ): Promise<Transaction> {
    const transaction = await this.findById(id, callerId);
    this.assertCanMutate(callerId, transaction);

    if (
      transaction.state === TransactionState.COMPLETED ||
      transaction.state === TransactionState.CANCELLED
    ) {
      throw new ConflictException('Transaction is already finalized');
    }

    // First attempt to execute synchronously
    try {
      return await this.execute(id, callerId, dto);
    } catch (error) {
      // Check if the error is retryable
      if (this.isRetryableError(error)) {
        this.logger.warn(
          `Transaction ${id} failed with retryable error, enqueuing for retry: ${(error as Error).message}`,
        );

        // Get the transaction XDR from the contract client
        let transactionXdr: string;
        try {
          const txData = await this.txContract.getTransactionData(
            Number(transaction.contractTxId),
          );
          transactionXdr = txData.xdr || '';
        } catch (txError) {
          this.logger.error(
            `Failed to get transaction XDR for retry: ${(txError as Error).message}`,
          );
          throw error;
        }

        // Enqueue for retry
        const retryRecord = await this.retryQueueService.enqueueRetry(
          transaction.id,
          transaction.contractTxId,
          transactionXdr,
          undefined, // signature will be handled by the worker
          (error as Error).message,
          {
            originalError: (error as Error).message,
            callerId,
            dto,
          },
        );

        // Update transaction state to PENDING_RETRY
        transaction.state = TransactionState.PENDING_RETRY;
        transaction.contractState = 'pending_retry';
        transaction.errorReason = (error as Error).message;
        await this.transactionRepo.save(transaction);

        // Return the transaction with retry info
        const result = await this.findById(id, callerId);
        result.metadata = {
          ...(result.metadata || {}),
          retryId: retryRecord.retryId,
          retryStatus: TransactionRetryStatus.PENDING,
        };

        this.logger.log(
          `Transaction ${id} enqueued for retry with retryId ${retryRecord.retryId}`,
        );

        return result;
      }

      // Non-retryable error, throw it
      throw error;
    }
  }

  /**
   * Check if an error is retryable
   * Network errors, timeouts, and certain contract errors are retryable
   */
  private isRetryableError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    const message = error.message.toLowerCase();

    // Network and timeout errors
    if (
      message.includes('timeout') ||
      message.includes('timed out') ||
      message.includes('network') ||
      message.includes('fetch failed') ||
      message.includes('unavailable') ||
      message.includes('connection refused') ||
      message.includes('econnrefused') ||
      message.includes('econnreset') ||
      message.includes('socket hang up')
    ) {
      return true;
    }

    // Soroban-specific errors that are retryable
    if (
      message.includes('tx_bad_seq') ||
      message.includes('bad sequence') ||
      message.includes('queue is full') ||
      message.includes('rate limit') ||
      message.includes('too many requests')
    ) {
      return true;
    }

    // Contract errors that might resolve with retry
    if (
      message.includes('temporarily unavailable') ||
      message.includes('busy') ||
      message.includes('pending')
    ) {
      return true;
    }

    // Non-retryable errors
    if (
      message.includes('invalid') ||
      message.includes('not found') ||
      message.includes('unauthorized') ||
      message.includes('forbidden') ||
      message.includes('already') ||
      message.includes('insufficient')
    ) {
      return false;
    }

    // Default: retry if it's a server error or unknown
    return message.includes('server') || message.includes('internal');
  }

  /**
   * Execute a transaction with enhanced retry capability
   * Preserves existing behavior while adding retry queue support
   */
  async execute(
    id: number,
    callerId: string,
    dto: ExecuteTransactionDto,
  ): Promise<Transaction> {
    const transaction = await this.findById(id, callerId);
    this.assertCanMutate(callerId, transaction);

    if (
      transaction.state === TransactionState.COMPLETED ||
      transaction.state === TransactionState.CANCELLED
    ) {
      throw new ConflictException('Transaction is already finalized');
    }

    // If transaction is already in retry state, check retry status
    if (transaction.state === TransactionState.PENDING_RETRY) {
      const retryId = transaction.metadata?.retryId as string;
      if (retryId) {
        const retryStatus =
          await this.retryQueueService.getRetryStatus(retryId);
        if (retryStatus) {
          if (retryStatus.status === TransactionRetryStatus.COMPLETED) {
            // Retry succeeded, update transaction
            transaction.state = TransactionState.COMPLETED;
            transaction.contractState = 'completed';
            await this.transactionRepo.save(transaction);
            await this.applySettlement(transaction);
            await this.invalidateCaches(transaction);
            return transaction;
          }
          if (retryStatus.status === TransactionRetryStatus.DLQ) {
            throw new ConflictException(
              `Transaction ${id} is in DLQ. Use admin API to retry.`,
            );
          }
          if (retryStatus.status === TransactionRetryStatus.PENDING) {
            // Retry is still pending, return current state
            return transaction;
          }
        }
      }
    }

    transaction.state = TransactionState.EXECUTING;
    transaction.executedAt = this.getLedgerTimestamp();
    await this.transactionRepo.save(transaction);

    try {
      const rawResult = await this.txContract.executeTransaction(
        Number(transaction.contractTxId),
        dto.maxGas || this.getGasCeiling(),
        dto.config || {},
      );
      const result = this.parseExecutionResult(rawResult);

      transaction.contractState =
        this.toScalarString(result.status) || 'completed';
      transaction.totalGasUsed =
        result.gasUsed !== undefined
          ? this.toScalarString(result.gasUsed)
          : undefined;
      transaction.totalCost =
        result.totalCost !== undefined
          ? this.toScalarString(result.totalCost)
          : undefined;
      transaction.operationResults = this.toRecord(result.operationResults);

      if (transaction.contractState === 'failed') {
        transaction.state = TransactionState.FAILED;
        transaction.errorReason =
          this.toScalarString(result.error) || 'execution failed';
      } else {
        transaction.state = TransactionState.COMPLETED;
        transaction.completedAt = this.getLedgerTimestamp();
        await this.applySettlement(transaction);
      }

      const saved = await this.transactionRepo.save(transaction);
      await this.invalidateCaches(saved);
      return saved;
    } catch (error) {
      // If there's a retryable error, enqueue for retry
      if (this.isRetryableError(error)) {
        this.logger.warn(
          `Transaction ${id} failed with retryable error during execution: ${(error as Error).message}`,
        );

        // Get the transaction XDR
        let transactionXdr: string;
        try {
          const txData = await this.txContract.getTransactionData(
            Number(transaction.contractTxId),
          );
          transactionXdr = txData.xdr || '';
        } catch (txError) {
          this.logger.error(
            `Failed to get transaction XDR for retry: ${(txError as Error).message}`,
          );
          transaction.state = TransactionState.FAILED;
          transaction.errorReason = (error as Error).message;
          const failed = await this.transactionRepo.save(transaction);
          await this.invalidateCaches(failed);
          throw this.mapContractError(error);
        }

        const retryRecord = await this.retryQueueService.enqueueRetry(
          transaction.id,
          transaction.contractTxId,
          transactionXdr,
          undefined,
          (error as Error).message,
          {
            originalError: (error as Error).message,
            callerId,
            dto,
          },
        );

        transaction.state = TransactionState.PENDING_RETRY;
        transaction.contractState = 'pending_retry';
        transaction.errorReason = (error as Error).message;
        transaction.metadata = {
          ...(transaction.metadata || {}),
          retryId: retryRecord.retryId,
          retryStatus: TransactionRetryStatus.PENDING,
        };

        const saved = await this.transactionRepo.save(transaction);
        await this.invalidateCaches(saved);
        return saved;
      }

      // Non-retryable error
      transaction.state = TransactionState.FAILED;
      transaction.errorReason = (error as Error).message;
      const failed = await this.transactionRepo.save(transaction);
      await this.invalidateCaches(failed);
      throw this.mapContractError(error);
    }
  }

  async cancel(
    id: number,
    callerId: string,
    dto: CancelTransactionDto,
  ): Promise<Transaction> {
    const transaction = await this.findById(id, callerId);
    this.assertCanMutate(callerId, transaction);

    if (
      transaction.state === TransactionState.COMPLETED ||
      transaction.state === TransactionState.CANCELLED
    ) {
      throw new ConflictException('Transaction is already finalized');
    }

    // Check if there's a pending retry and cancel it
    if (transaction.state === TransactionState.PENDING_RETRY) {
      const retryId = transaction.metadata?.retryId as string;
      if (retryId) {
        try {
          await this.retryQueueService.cancelRetry(retryId);
        } catch (cancelError) {
          this.logger.warn(
            `Failed to cancel retry ${retryId}: ${(cancelError as Error).message}`,
          );
        }
      }
    }

    await this.txContract.cancelTransaction(
      Number(transaction.contractTxId),
      dto.reason || 'cancelled_by_user',
    );

    transaction.state = TransactionState.CANCELLED;
    transaction.contractState = 'cancelled';
    transaction.errorReason = dto.reason;
    const saved = await this.transactionRepo.save(transaction);
    await this.invalidateCaches(saved);
    return saved;
  }

  async recover(
    id: number,
    callerId: string,
    dto: RecoverTransactionDto,
  ): Promise<Transaction> {
    const transaction = await this.findById(id, callerId);
    this.assertCanMutate(callerId, transaction);

    const strategy = dto.strategy || 'retry';
    await this.txContract.recoverTransaction(
      Number(transaction.contractTxId),
      strategy,
    );

    if (strategy === 'rollback') {
      await this.rollbackSettlement(transaction);
      transaction.state = TransactionState.ROLLED_BACK;
      transaction.contractState = 'rolled_back';
    } else {
      transaction.state = TransactionState.PENDING;
      transaction.contractState = 'pending';
    }

    const saved = await this.transactionRepo.save(transaction);
    await this.invalidateCaches(saved);
    return saved;
  }

  getGasEstimateCacheKey(
    id: number | string,
    contractTxId: number | string,
  ): string {
    return `tx-gas-estimate:${id}:${contractTxId}`;
  }

  async estimateGas(id: number, callerId: string): Promise<GasEstimateResult> {
    const transaction = await this.findById(id, callerId);
    const cacheKey = this.getGasEstimateCacheKey(
      transaction.id,
      transaction.contractTxId,
    );

    const cached = await this.cacheManager.get<CachedGasEstimate>(cacheKey);
    if (cached && typeof cached.estimatedGas === 'number') {
      return {
        id: transaction.id,
        contractTxId: transaction.contractTxId,
        estimatedGas: cached.estimatedGas,
        cachedAt: cached.cachedAt,
        expiresAt: cached.expiresAt,
      };
    }

    const estimate = await this.txContract.estimateTransactionGas(
      Number(transaction.contractTxId),
    );

    const ttlSeconds = Number(
      this.configService.get<string | number>(
        'TRANSACTION_GAS_ESTIMATE_TTL_SECONDS',
      ) ?? DEFAULT_GAS_ESTIMATE_TTL_SECONDS,
    );
    const now = Date.now();
    const ttlMs = ttlSeconds * 1000;
    const cachedAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    const payload: CachedGasEstimate = {
      estimatedGas: estimate,
      cachedAt,
      expiresAt,
    };

    await this.cacheManager.set(cacheKey, payload, ttlMs);

    return {
      id: transaction.id,
      contractTxId: transaction.contractTxId,
      estimatedGas: estimate,
      cachedAt,
      expiresAt,
    };
  }

  async addSignature(
    id: number,
    callerId: string,
    signature: string,
  ): Promise<Transaction> {
    const transaction = await this.findById(id, callerId);

    await this.txContract.addSignature(
      Number(transaction.contractTxId),
      callerId,
      signature,
    );

    const previous = this.toRecord(transaction.operationResults) || {};
    const signatureValue = previous.signatures;
    const existingSignatures: string[] = Array.isArray(signatureValue)
      ? signatureValue.filter(
          (value): value is string => typeof value === 'string',
        )
      : [];

    transaction.operationResults = {
      ...previous,
      signatures: [...existingSignatures, callerId],
    };

    const saved = await this.transactionRepo.save(transaction);
    await this.invalidateCaches(saved);
    return saved;
  }

  async batchCreate(
    callerId: string,
    dto: BatchCreateTransactionsDto,
  ): Promise<Transaction[]> {
    await this.assertCanUseBatch(callerId, dto.blueprints);

    if (dto.blueprints.length > this.getBatchMaxSize()) {
      throw new BadRequestException('Batch size exceeds configured maximum');
    }

    const blueprintPayload = dto.blueprints.map((blueprint) => ({
      creator: blueprint.creatorId,
      metadata: blueprint.metadata || {},
      operations: blueprint.operations || [],
    }));

    const contractIds =
      await this.txContract.batchCreateTransactions(blueprintPayload);

    const now = this.getLedgerTimestamp();
    const entities = dto.blueprints.map((blueprint, index) => {
      return this.transactionRepo.create({
        contractTxId: String(contractIds[index] || now + index),
        buyerId: callerId,
        sellerId: blueprint.sellerId,
        nftId: blueprint.nftId,
        nftContractId: blueprint.nftContractId,
        nftTokenId: blueprint.nftTokenId,
        amount: blueprint.amount.toString(),
        currency: blueprint.currency || 'XLM',
        state: TransactionState.PENDING,
        contractState: 'pending',
        createdAt: now,
        metadata: blueprint.metadata,
      });
    });

    const saved = await this.transactionRepo.save(entities);
    for (const item of saved) {
      await this.invalidateCaches(item);
    }

    return saved;
  }

  /**
   * Maps the contract's per-item batch outcome (result_ids) back onto each
   * local transaction instead of blindly marking everything EXECUTING
   * (#813). States are left untouched if the contract call itself throws,
   * since at that point we don't know anything happened on-chain at all.
   */
  async batchExecute(
    callerId: string,
    dto: BatchExecuteTransactionsDto,
  ): Promise<BatchExecuteResultItem[]> {
    const localTransactions = await this.transactionRepo.find({
      where: dto.ids.map((id) => ({ id })),
    });

    if (localTransactions.length !== dto.ids.length) {
      throw new NotFoundException('One or more transactions were not found');
    }

    for (const transaction of localTransactions) {
      this.assertCanMutate(callerId, transaction);
    }

    const contractIds = localTransactions.map((tx) => Number(tx.contractTxId));

    let rawResult: unknown;
    try {
      rawResult = await this.txContract.batchExecuteTransactions(
        contractIds,
        dto.config || { maxGas: dto.maxGas || this.getGasCeiling() },
      );
    } catch (error) {
      this.logger.error(
        `Batch execute call failed for transactions [${contractIds.join(', ')}]: ${(error as Error).message}`,
      );
      throw this.mapContractError(error);
    }

    const succeededContractIds = this.parseBatchExecutionResult(rawResult);

    const results: BatchExecuteResultItem[] = [];
    for (const tx of localTransactions) {
      if (succeededContractIds.has(Number(tx.contractTxId))) {
        tx.state = TransactionState.COMPLETED;
        tx.contractState = 'completed';
        tx.executedAt = this.getLedgerTimestamp();
        tx.completedAt = this.getLedgerTimestamp();
        await this.applySettlement(tx);
        const saved = await this.transactionRepo.save(tx);
        await this.invalidateCaches(saved);
        results.push({ id: saved.id, state: saved.state });
        continue;
      }

      results.push(await this.handleBatchItemFailure(tx, callerId));
    }

    return results;
  }

  /**
   * The contract's batch result only reports succeeded/failed counts and
   * the succeeded ids (#813) — it doesn't surface a per-item error reason,
   * so `getTransactionStatus` is used as a best-effort signal and run
   * through the same `isRetryableError` classifier the single-transaction
   * execute() path uses, rather than inventing a new one.
   */
  private async handleBatchItemFailure(
    tx: Transaction,
    callerId: string,
  ): Promise<BatchExecuteResultItem> {
    tx.executedAt = tx.executedAt || this.getLedgerTimestamp();

    let statusMessage = 'Transaction failed during batch execution';
    try {
      const status = await this.txContract.getTransactionStatus(
        Number(tx.contractTxId),
      );
      if (status && status !== 'unknown') {
        statusMessage = `Transaction failed during batch execution (status: ${status})`;
      }
    } catch {
      // Best-effort only — fall back to the generic message above.
    }

    if (this.isRetryableError(new Error(statusMessage))) {
      try {
        const txData = await this.txContract.getTransactionData(
          Number(tx.contractTxId),
        );
        const transactionXdr = txData.xdr || '';
        if (transactionXdr) {
          const retryRecord = await this.retryQueueService.enqueueRetry(
            tx.id,
            tx.contractTxId,
            transactionXdr,
            undefined,
            statusMessage,
            { originalError: statusMessage, callerId, batch: true },
          );

          tx.state = TransactionState.PENDING_RETRY;
          tx.contractState = 'pending_retry';
          tx.errorReason = statusMessage;
          tx.metadata = {
            ...(tx.metadata || {}),
            retryId: retryRecord.retryId,
            retryStatus: TransactionRetryStatus.PENDING,
          };
          const saved = await this.transactionRepo.save(tx);
          await this.invalidateCaches(saved);
          return {
            id: saved.id,
            state: saved.state,
            errorReason: statusMessage,
          };
        }
      } catch (txError) {
        this.logger.error(
          `Failed to get transaction XDR for batch retry: ${(txError as Error).message}`,
        );
      }
    }

    tx.state = TransactionState.FAILED;
    tx.errorReason = statusMessage;
    const saved = await this.transactionRepo.save(tx);
    await this.invalidateCaches(saved);
    return { id: saved.id, state: saved.state, errorReason: statusMessage };
  }

  private parseBatchExecutionResult(value: unknown): Set<number> {
    if (!value || typeof value !== 'object') {
      return new Set();
    }
    const payload = value as Record<string, unknown>;
    const rawIds = payload.result_ids ?? payload.resultIds;
    if (!Array.isArray(rawIds)) {
      return new Set();
    }
    return new Set(rawIds.map((id) => Number(id)));
  }

  async getTransactionsForUser(userId: string, query: TransactionQueryDto) {
    const cacheKey = this.getUserHistoryCacheKey(userId, query);
    const cached = await this.cacheManager.get<{
      data: Transaction[];
      page: number;
      limit: number;
      total: number;
    }>(cacheKey);

    if (cached) {
      return cached;
    }

    const qb = this.transactionRepo
      .createQueryBuilder('tx')
      .where(
        new Brackets((where) => {
          where
            .where('tx.buyerId = :userId', { userId })
            .orWhere('tx.sellerId = :userId', { userId });
        }),
      )
      .orderBy('tx.createdAt', 'DESC');

    if (query.state) {
      qb.andWhere('tx.state = :state', { state: query.state });
    }

    if (query.nftId) {
      qb.andWhere('tx.nftId = :nftId', { nftId: query.nftId });
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    const [data, total] = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const syncedData = await this.syncTransactionsFromContract(data);
    const payload = { data: syncedData, page, limit, total };
    await this.cacheManager.set(cacheKey, payload, 60_000);
    return payload;
  }

  async findById(id: number, callerId?: string): Promise<Transaction> {
    const transaction = await this.transactionRepo.findOne({ where: { id } });
    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }

    if (callerId) {
      this.assertCanRead(callerId, transaction);
    }

    return this.syncContractState(transaction);
  }

  async getByNft(nftId: string): Promise<Transaction[]> {
    const cacheKey = `tx-history:nft:${nftId}`;
    const cached = await this.cacheManager.get<Transaction[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const where: Array<
      { nftId: string } | { nftContractId: string; nftTokenId: string }
    > = [{ nftId }];
    if (nftId.includes(':')) {
      const [contractId, tokenId] = nftId.split(':');
      if (contractId && tokenId) {
        where.push({ nftContractId: contractId, nftTokenId: tokenId });
      }
    }

    const data = await this.transactionRepo.find({
      where,
      order: { createdAt: 'DESC' },
    });

    const synced = await this.syncTransactionsFromContract(data);
    await this.cacheManager.set(cacheKey, synced, 60_000);
    return synced;
  }

  async getByUser(userId: string): Promise<Transaction[]> {
    const cacheKey = this.getUserHistoryCacheKey(userId, {});
    const cached = await this.cacheManager.get<Transaction[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const data = await this.transactionRepo.find({
      where: [{ buyerId: userId }, { sellerId: userId }],
      order: { createdAt: 'DESC' },
    });

    const synced = await this.syncTransactionsFromContract(data);
    await this.cacheManager.set(cacheKey, synced, 60_000);
    return synced;
  }

  async getQuickStatus(id: number, callerId?: string) {
    const transaction = await this.findById(id, callerId);
    // Check if there's a retry in progress
    let retryInfo: {
      retryId: string;
      status: TransactionRetryStatus;
      attemptCount: number;
      maxAttempts: number;
      nextRetryAt?: number;
    } | null = null;
    if (transaction.state === TransactionState.PENDING_RETRY) {
      const retryId = transaction.metadata?.retryId as string;
      if (retryId) {
        const retryStatus =
          await this.retryQueueService.getRetryStatus(retryId);
        if (retryStatus) {
          retryInfo = {
            retryId: retryStatus.retryId,
            status: retryStatus.status,
            attemptCount: retryStatus.attemptCount,
            maxAttempts: retryStatus.maxAttempts,
            nextRetryAt: retryStatus.nextRetryAt,
          };
        }
      }
    }

    return {
      id: transaction.id,
      contractTxId: transaction.contractTxId,
      state: transaction.state,
      contractState: transaction.contractState,
      errorReason: transaction.errorReason,
      retryInfo,
    };
  }

  async assertCanUseBatch(
    callerId: string,
    blueprints: BatchCreateTransactionBlueprintDto[],
  ): Promise<void> {
    const caller = await this.usersService.findById(callerId);
    if (!caller) {
      throw new UnauthorizedException('Invalid caller');
    }

    if (caller.role === UserRole.ADMIN) {
      return;
    }

    const canCreate = blueprints.every((blueprint) => {
      return blueprint.creatorId === callerId;
    });

    if (!canCreate) {
      throw new UnauthorizedException(
        'Batch operations are admin/creator only',
      );
    }
  }

  /**
   * Get retry status for a transaction
   */
  async getTransactionRetryStatus(transactionId: number): Promise<{
    retries: Array<{
      retryId: string;
      status: TransactionRetryStatus;
      attemptCount: number;
      maxAttempts: number;
      lastError?: string;
      createdAt: number;
      nextRetryAt?: number;
      completedAt?: number;
    }>;
  }> {
    const retries =
      await this.retryQueueService.getRetriesForTransaction(transactionId);
    return {
      retries: retries.map((retry) => ({
        retryId: retry.retryId,
        status: retry.status,
        attemptCount: retry.attemptCount,
        maxAttempts: retry.maxAttempts,
        lastError: retry.lastError,
        createdAt: retry.createdAt,
        nextRetryAt: retry.nextRetryAt,
        completedAt: retry.completedAt,
      })),
    };
  }

  private async syncContractState(
    transaction: Transaction,
  ): Promise<Transaction> {
    try {
      const status = await this.txContract.getTransactionStatus(
        Number(transaction.contractTxId),
      );
      transaction.contractState = status;

      if (
        status === 'failed' &&
        transaction.state !== TransactionState.FAILED &&
        transaction.state !== TransactionState.PENDING_RETRY
      ) {
        transaction.state = TransactionState.FAILED;
      }

      return this.transactionRepo.save(transaction);
    } catch {
      return transaction;
    }
  }

  private async syncTransactionsFromContract(
    transactions: Transaction[],
  ): Promise<Transaction[]> {
    return Promise.all(
      transactions.map(async (transaction) => {
        const synced = await this.syncContractState(transaction);
        try {
          const events = await this.txContract.getTransactionEvents(
            Number(synced.contractTxId),
          );
          const previous = this.toRecord(synced.operationResults) || {};
          synced.operationResults = {
            ...previous,
            contractEvents: events,
          };
          return this.transactionRepo.save(synced);
        } catch {
          return synced;
        }
      }),
    );
  }

  private assertCanRead(callerId: string, transaction: Transaction): void {
    if (callerId !== transaction.buyerId && callerId !== transaction.sellerId) {
      throw new UnauthorizedException('Not allowed to access this transaction');
    }
  }

  private assertCanMutate(callerId: string, transaction: Transaction): void {
    this.assertCanRead(callerId, transaction);
    if (transaction.state === TransactionState.CANCELLED) {
      throw new ConflictException('Transaction already cancelled');
    }
  }

  async applySettlement(transaction: Transaction): Promise<void> {
    const listingId = this.readStringMetadata(transaction, 'listingId');
    if (listingId) {
      const listing = await this.listingRepo.findOne({
        where: { id: listingId },
      });
      if (listing) {
        listing.status = ListingStatus.SOLD;
        await this.listingRepo.save(listing);
      }
    }

    const auctionId = this.readStringMetadata(transaction, 'auctionId');
    if (auctionId) {
      const auction = await this.auctionRepo.findOne({
        where: { id: auctionId },
      });
      if (auction) {
        auction.status = AuctionStatus.SETTLED;
        auction.winnerId = transaction.buyerId ?? undefined;
        auction.currentPrice = Number(transaction.amount);
        await this.auctionRepo.save(auction);
      }
    }

    if (!transaction.buyerId) return;

    const buyer = await this.usersService.findById(transaction.buyerId);
    const buyerStellarAddress = buyer?.walletAddress || buyer?.address;
    if (buyerStellarAddress) {
      const legacyNft = await this.stellarNftRepo.findOne({
        where: {
          contractId: transaction.nftContractId,
          tokenId: transaction.nftTokenId,
        },
      });
      if (legacyNft) {
        legacyNft.owner = buyerStellarAddress;
        await this.stellarNftRepo.save(legacyNft);
      }
    }

    const nft = await this.resolveNft(transaction);
    if (!nft) {
      return;
    }

    await this.nftService.updateOwnershipViaContract(
      nft.id,
      transaction.buyerId,
      transaction.amount,
    );

    const metadataPayload = {
      nftId: nft.id,
      contractAddress: transaction.nftContractId,
      tokenId: transaction.nftTokenId,
      ownerId: transaction.buyerId,
      amount: transaction.amount,
      currency: transaction.currency,
      updatedAt: new Date().toISOString(),
    };
    const metadataBuffer = Buffer.from(
      JSON.stringify(metadataPayload, null, 2),
      'utf8',
    );
    const storedAsset = await this.storageService.storeAsset(
      {
        originalname: `nft-${nft.id}-ownership.json`,
        mimetype: 'application/json',
        size: metadataBuffer.length,
        buffer: metadataBuffer,
      },
      transaction.buyerId,
      { transactionId: transaction.id, type: 'ownership-transfer' },
    );

    transaction.ipfsMetadataUri = storedAsset.ipfs.uri || undefined;
    await this.transactionRepo.save(transaction);
  }

  private async rollbackSettlement(transaction: Transaction): Promise<void> {
    const listingId = this.readStringMetadata(transaction, 'listingId');
    if (listingId) {
      const listing = await this.listingRepo.findOne({
        where: { id: listingId },
      });
      if (listing) {
        listing.status = ListingStatus.ACTIVE;
        await this.listingRepo.save(listing);
      }
    }

    const auctionId = this.readStringMetadata(transaction, 'auctionId');
    if (auctionId) {
      const auction = await this.auctionRepo.findOne({
        where: { id: auctionId },
      });
      if (auction) {
        auction.status = AuctionStatus.ACTIVE;
        auction.winnerId = undefined;
        await this.auctionRepo.save(auction);
      }
    }
  }

  private async resolveNft(transaction: Transaction): Promise<Nft | null> {
    if (transaction.nftId) {
      const nft = await this.nftRepo.findOne({
        where: { id: transaction.nftId },
      });
      if (nft) {
        return nft;
      }
    }

    return this.nftRepo.findOne({
      where: {
        contractAddress: transaction.nftContractId,
        tokenId: transaction.nftTokenId,
      },
    });
  }

  private buildOperations(
    operations?: TransactionOperationDto[],
  ): Array<Record<string, unknown>> {
    if (operations?.length) {
      return operations.map((operation) => ({
        type: operation.type,
        payload: operation.payload || {},
      }));
    }

    return [
      { type: 'nft_transfer', payload: { validated: true } },
      { type: 'payment', payload: { validated: true } },
      { type: 'royalty', payload: { validated: true } },
    ];
  }

  private getLedgerTimestamp(): number {
    return Math.floor(Date.now() / 1000);
  }

  private getGasCeiling(): number {
    return Number(
      this.configService.get('TRANSACTION_GAS_CEILING') || 1_000_000,
    );
  }

  private getBatchMaxSize(): number {
    return Number(this.configService.get('TRANSACTION_BATCH_MAX_SIZE') || 50);
  }

  private readStringMetadata(
    transaction: Transaction,
    key: string,
  ): string | undefined {
    const value = transaction.metadata?.[key];
    return typeof value === 'string' ? value : undefined;
  }

  private mapContractError(error: unknown): Error {
    const message = error instanceof Error ? error.message : 'Contract error';

    if (message.includes('TransactionNotFound')) {
      return new NotFoundException(message);
    }
    if (
      message.includes('InvalidStateTransition') ||
      message.includes('AlreadyFinalized')
    ) {
      return new ConflictException(message);
    }
    if (message.includes('DependencyNotMet')) {
      return new UnprocessableEntityException(message);
    }
    if (message.includes('SignatureMissing')) {
      return new UnauthorizedException(message);
    }
    if (message.includes('InvalidOperation')) {
      return new BadRequestException(message);
    }

    return new BadRequestException(message);
  }

  private toScalarString(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'bigint') {
      return String(value);
    }
    return undefined;
  }

  private parseExecutionResult(value: unknown): ContractExecutionResult {
    if (!value || typeof value !== 'object') {
      return {};
    }

    const payload = value as Record<string, unknown>;
    return {
      status: payload.status,
      gasUsed: payload.gasUsed,
      totalCost: payload.totalCost,
      operationResults: payload.operationResults,
      error: payload.error,
    };
  }

  private toRecord(value: unknown): Record<string, unknown> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }

    return value as Record<string, unknown>;
  }

  private getUserHistoryCacheKey(
    userId: string,
    query: Partial<TransactionQueryDto>,
  ): string {
    return `tx-history:user:${userId}:${JSON.stringify(query || {})}`;
  }

  async invalidateCaches(transaction: Transaction): Promise<void> {
    const userHistoryKeys = [transaction.buyerId, transaction.sellerId]
      .filter((userId): userId is string => Boolean(userId))
      .map((userId) => this.getUserHistoryCacheKey(userId, {}));
    const gasCacheKey = this.getGasEstimateCacheKey(
      transaction.id,
      transaction.contractTxId,
    );
    await Promise.all([
      ...userHistoryKeys.map((key) => this.cacheManager.del(key)),
      this.cacheManager.del(`tx-history:nft:${transaction.nftId || ''}`),
      this.cacheManager.del(
        `tx-history:nft:${transaction.nftContractId}:${transaction.nftTokenId}`,
      ),
      this.cacheManager.del(gasCacheKey),
    ]);
  }

  /**
   * Create an off-chain payment transaction (credit card, Stripe)
   * Transaction starts in PENDING state and waits for webhook confirmation
   */
  async createOffchainPaymentTransaction(
    listingId: string,
    buyerId: string,
    params: {
      amount: number;
      paymentMethod: PaymentMethod;
      stripePaymentIntentId: string;
      paymentIntentSecret?: string;
    },
  ): Promise<Transaction> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    if (listing.status !== 'ACTIVE') {
      throw new ConflictException('Listing is not active');
    }

    // Validate payment method is off-chain
    if (
      !(OFFCHAIN_PAYMENT_METHODS as readonly PaymentMethod[]).includes(
        params.paymentMethod,
      )
    ) {
      throw new BadRequestException(
        `Payment method ${params.paymentMethod} is not supported for off-chain payments`,
      );
    }

    // Create transaction in PENDING state
    const transaction = this.transactionRepo.create({
      contractTxId: `offchain_${Date.now()}_${listingId}`,
      buyerId,
      sellerId: listing.sellerId,
      nftContractId: listing.nftContractId,
      nftTokenId: listing.nftTokenId,
      amount: params.amount.toString(),
      currency: listing.currency || 'USD',
      state: TransactionState.PENDING,
      contractState: 'pending_offchain',
      createdAt: this.getLedgerTimestamp(),
      metadata: {
        listingId,
        paymentMethod: params.paymentMethod,
        stripePaymentIntentId: params.stripePaymentIntentId,
        paymentIntentSecret: params.paymentIntentSecret,
        paymentType: 'offchain',
        source: 'listing',
      },
    });

    const saved = await this.transactionRepo.save(transaction);

    this.logger.log(
      `Off-chain payment initiated: transaction=${saved.id}, method=${params.paymentMethod}, intent=${params.stripePaymentIntentId}`,
    );

    await this.invalidateCaches(saved);
    return saved;
  }

  /**
   * Create and execute a bundle purchase with discount logic
   */
  async createAndExecuteBundlePurchase(
    listingId: string,
    buyerId: string,
    params: {
      amount: number;
      paymentMethod: PaymentMethod;
      bundleItemIds: string[];
      discountPercentage: number;
    },
  ): Promise<Transaction> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    if (listing.status !== 'ACTIVE') {
      throw new ConflictException('Listing is not active');
    }

    // Validate bundle items exist and are active
    const bundleListings = await this.listingRepo.find({
      where: {
        id: In(params.bundleItemIds),
        status: ListingStatus.ACTIVE,
      },
    });

    if (bundleListings.length !== params.bundleItemIds.length) {
      throw new BadRequestException(
        'One or more bundle items are not available',
      );
    }

    // Calculate total bundle price with discount
    const originalTotal = bundleListings.reduce(
      (sum, item) => sum + Number(item.price),
      0,
    );
    const discountMultiplier = 1 - (params.discountPercentage || 0) / 100;
    const finalPrice = Math.round(originalTotal * discountMultiplier);

    // Validate the final price matches the expected amount
    if (Math.abs(finalPrice - params.amount) > 1) {
      throw new BadRequestException(
        `Price mismatch: expected ${finalPrice}, got ${params.amount}`,
      );
    }

    // Create transaction for the bundle
    const metadata = {
      listingId,
      bundleItemIds: params.bundleItemIds,
      discountPercentage: params.discountPercentage,
      originalTotal,
      paymentMethod: params.paymentMethod,
      source: 'bundle',
    };

    const operations = this.buildOperations([
      {
        type: 'bundle_purchase',
        payload: {
          listingIds: [listingId, ...params.bundleItemIds],
          discountPercentage: params.discountPercentage,
          originalTotal,
        },
      },
      {
        type: 'nft_transfer',
        payload: {
          listingIds: [listingId, ...params.bundleItemIds],
        },
      },
      {
        type: 'payment',
        payload: {
          amount: params.amount,
          currency: listing.currency || 'XLM',
        },
      },
      {
        type: 'royalty',
        payload: { validated: true },
      },
    ]);

    // Create contract transaction
    let contractTxId: number;
    try {
      contractTxId = await this.txContract.createTransaction(
        buyerId,
        metadata,
        operations,
      );

      for (const operation of operations) {
        await this.txContract.addOperation(contractTxId, operation);
      }
    } catch (error) {
      throw this.mapContractError(error);
    }

    // Create transaction record
    const transaction = this.transactionRepo.create({
      contractTxId: String(contractTxId),
      buyerId,
      sellerId: listing.sellerId,
      nftContractId: listing.nftContractId,
      nftTokenId: listing.nftTokenId,
      amount: params.amount.toString(),
      currency: listing.currency || 'XLM',
      state: TransactionState.PENDING,
      contractState: 'pending',
      createdAt: this.getLedgerTimestamp(),
      metadata,
    });

    const saved = await this.transactionRepo.save(transaction);

    try {
      const executed = await this.execute(saved.id, buyerId, {
        maxGas: this.getGasCeiling(),
        config: { auto: true },
      });

      // Update all bundle listings to SOLD
      for (const bundleItem of bundleListings) {
        bundleItem.status = ListingStatus.SOLD;
        await this.listingRepo.save(bundleItem);
      }

      await this.invalidateCaches(executed);
      return executed;
    } catch (error) {
      this.logger.warn(
        `Bundle transaction ${saved.id} execution failed: ${(error as Error).message}`,
      );
      const fallback = await this.findById(saved.id, buyerId);
      await this.invalidateCaches(fallback);
      return fallback;
    }
  }

  /**
   * Confirm an off-chain payment (called by webhook)
   * Updates transaction from PENDING to COMPLETED
   */
  async confirmOffchainPayment(
    paymentIntentId: string,
    status: 'succeeded' | 'failed',
    metadata?: Record<string, unknown>,
  ): Promise<Transaction> {
    const transaction = await this.transactionRepo.findOne({
      where: {
        metadata: {
          stripePaymentIntentId: paymentIntentId,
        },
      },
    });

    if (!transaction) {
      throw new NotFoundException(
        `Transaction not found for payment intent: ${paymentIntentId}`,
      );
    }

    if (transaction.state !== TransactionState.PENDING) {
      throw new ConflictException(
        `Transaction ${transaction.id} is already ${transaction.state}`,
      );
    }

    if (status === 'failed') {
      transaction.state = TransactionState.FAILED;
      transaction.errorReason = 'Payment failed or cancelled';
      await this.transactionRepo.save(transaction);
      await this.invalidateCaches(transaction);
      return transaction;
    }

    // Payment succeeded - execute the transaction
    transaction.state = TransactionState.EXECUTING;
    transaction.contractState = 'executing_offchain';
    transaction.executedAt = this.getLedgerTimestamp();
    transaction.metadata = {
      ...transaction.metadata,
      confirmedAt: new Date().toISOString(),
      ...metadata,
    };

    await this.transactionRepo.save(transaction);

    if (!transaction.buyerId) {
      throw new ConflictException('Payment account is no longer available');
    }

    try {
      const executed = await this.execute(transaction.id, transaction.buyerId, {
        maxGas: this.getGasCeiling(),
        config: { auto: true },
      });

      // Update listing status
      const listingId = this.readStringMetadata(transaction, 'listingId');
      if (listingId) {
        const listing = await this.listingRepo.findOne({
          where: { id: listingId },
        });
        if (listing) {
          listing.status = ListingStatus.SOLD;
          await this.listingRepo.save(listing);
        }
      }

      await this.invalidateCaches(executed);
      return executed;
    } catch (error) {
      transaction.state = TransactionState.FAILED;
      transaction.errorReason = (error as Error).message;
      const failed = await this.transactionRepo.save(transaction);
      await this.invalidateCaches(failed);
      throw this.mapContractError(error);
    }
  }

  /**
   * Create and execute a listing purchase with payment method
   * Enhanced version of the existing method with payment method support
   */
  async createAndExecuteListingPurchaseWithPayment(
    listingId: string,
    buyerId: string,
    paymentMethod: PaymentMethod = PaymentMethod.XLM,
    tokenAddress?: string,
    maxGas?: number,
  ): Promise<Transaction> {
    const listing = await this.listingRepo.findOne({
      where: { id: listingId },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    if (listing.status !== 'ACTIVE') {
      throw new ConflictException('Listing is not active');
    }

    // For off-chain payments, use the off-chain method
    if (
      (OFFCHAIN_PAYMENT_METHODS as readonly PaymentMethod[]).includes(
        paymentMethod,
      )
    ) {
      throw new BadRequestException(
        `For ${paymentMethod} payments, use createOffchainPaymentTransaction`,
      );
    }

    // For native payments (XLM, USDC), use the existing method
    return this.createAndExecutePurchase(buyerId, {
      sellerId: listing.sellerId,
      nftContractId: listing.nftContractId,
      nftTokenId: listing.nftTokenId,
      amount: Number(listing.price),
      currency: paymentMethod === PaymentMethod.XLM ? 'XLM' : 'USDC',
      listingId,
      paymentMethod,
      tokenAddress,
      metadata: {
        source: 'listing',
        maxGas,
        paymentMethod,
        tokenAddress,
      },
    });
  }
}
