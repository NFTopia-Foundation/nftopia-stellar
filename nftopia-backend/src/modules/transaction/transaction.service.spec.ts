import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { TransactionService } from './transaction.service';
import { Transaction } from './entities/transaction.entity';
import { Listing } from '../listing/entities/listing.entity';
import { Auction } from '../auction/entities/auction.entity';
import { StellarNft } from '../../nft/entities/stellar-nft.entity';
import { Nft } from '../nft/entities/nft.entity';
import { TransactionContractClient } from '../stellar/transaction-contract.client';
import { UsersService } from '../../users/users.service';
import { NftService } from '../nft/nft.service';
import { StorageService } from '../../storage/storage.service';
import { TransactionRetryQueueService } from './transaction-retry-queue.service';
import { TransactionState } from './enums/transaction-state.enum';
import { UnauthorizedException } from '@nestjs/common';
import { UserRole } from '../../common/enums/user-role.enum';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { PaymentMethod } from '../payment/enums/payment-method.enum';

describe('TransactionService', () => {
  let service: TransactionService;

  const transactionRepo = {
    create: jest.fn(),
    save: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
    findBy: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  const listingRepo = {
    findOne: jest.fn(),
    find: jest.fn(), // Added find method
    save: jest.fn(),
  };

  const auctionRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
  };

  const stellarNftRepo = {
    findOne: jest.fn(),
    save: jest.fn(),
  };

  const nftRepo = {
    findOne: jest.fn(),
  };

  const txContract = {
    createTransaction: jest.fn(),
    addOperation: jest.fn(),
    executeTransaction: jest.fn(),
    cancelTransaction: jest.fn(),
    estimateTransactionGas: jest.fn(),
    batchCreateTransactions: jest.fn(),
    batchExecuteTransactions: jest.fn(),
    addSignature: jest.fn(),
    recoverTransaction: jest.fn(),
    getTransactionStatus: jest.fn(),
    getTransactionEvents: jest.fn(),
    getTransactionData: jest.fn(),
  };

  const usersService = {
    findById: jest.fn(),
  };

  const nftService = {
    updateOwnershipViaContract: jest.fn(),
  };

  const storageService = {
    storeAsset: jest.fn(),
  };

  const configService = {
    get: jest.fn((key: string): unknown => {
      if (key === 'TRANSACTION_GAS_CEILING') return 1_000_000;
      if (key === 'TRANSACTION_BATCH_MAX_SIZE') return 50;
      return undefined;
    }),
  };

  const cacheManager = {
    get: jest.fn(),
    set: jest.fn(),
    del: jest.fn(),
  };

  const retryQueueService = {
    enqueueRetry: jest.fn(),
    getRetryStatus: jest.fn(),
    cancelRetry: jest.fn(),
    getRetriesForTransaction: jest.fn(),
  };

  // Helper to create mock Transaction objects
  const createMockTransaction = (
    overrides: Partial<Transaction> = {},
  ): Transaction => {
    const base: Partial<Transaction> = {
      id: 1,
      contractTxId: 'mock',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '1',
      amount: '100',
      currency: 'XLM',
      state: TransactionState.PENDING,
      contractState: 'pending',
      metadata: {},
      createdAt: Math.floor(Date.now() / 1000),
    };
    return { ...base, ...overrides } as Transaction;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleRef = await Test.createTestingModule({
      providers: [
        TransactionService,
        { provide: getRepositoryToken(Transaction), useValue: transactionRepo },
        { provide: getRepositoryToken(Listing), useValue: listingRepo },
        { provide: getRepositoryToken(Auction), useValue: auctionRepo },
        { provide: getRepositoryToken(StellarNft), useValue: stellarNftRepo },
        { provide: getRepositoryToken(Nft), useValue: nftRepo },
        { provide: TransactionContractClient, useValue: txContract },
        { provide: UsersService, useValue: usersService },
        { provide: NftService, useValue: nftService },
        { provide: StorageService, useValue: storageService },
        { provide: ConfigService, useValue: configService },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        {
          provide: TransactionRetryQueueService,
          useValue: retryQueueService,
        },
      ],
    }).compile();

    service = moduleRef.get(TransactionService);
  });

  it('creates and executes purchase transactions', async () => {
    txContract.createTransaction.mockResolvedValue(101);
    txContract.addOperation.mockResolvedValue(undefined);

    const created = createMockTransaction({
      id: 1,
      contractTxId: '101',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'CABC',
      nftTokenId: '1',
      amount: '12.5',
      currency: 'XLM',
      state: TransactionState.PENDING,
      metadata: {},
    });

    transactionRepo.create.mockReturnValue(created);
    transactionRepo.save
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce(created)
      .mockResolvedValue({ ...created, state: TransactionState.COMPLETED });
    transactionRepo.findOne.mockResolvedValue(created);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });
    usersService.findById.mockResolvedValue({ id: 'buyer-1' });
    nftRepo.findOne.mockResolvedValue(null);

    const result = await service.createAndExecutePurchase('buyer-1', {
      sellerId: 'seller-1',
      nftContractId: 'CABC',
      nftTokenId: '1',
      amount: 12.5,
      paymentMethod: PaymentMethod.XLM,
    });

    expect(txContract.createTransaction).toHaveBeenCalled();
    expect(txContract.addOperation).toHaveBeenCalled();
    expect(result.contractTxId).toBe('101');
  });

  it('cancels a pending transaction', async () => {
    const tx = createMockTransaction({
      id: 2,
      contractTxId: '202',
      state: TransactionState.PENDING,
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.cancelTransaction.mockResolvedValue(undefined);
    transactionRepo.save.mockResolvedValue({
      ...tx,
      contractState: 'pending',
    });

    const result = await service.cancel(2, 'buyer-1', {
      reason: 'user_cancel',
    });

    expect(txContract.cancelTransaction).toHaveBeenCalledWith(
      202,
      'user_cancel',
    );
    expect(result.state).toBe(TransactionState.CANCELLED);
  });

  it('recovers with rollback strategy', async () => {
    const tx = createMockTransaction({
      id: 3,
      contractTxId: '303',
      state: TransactionState.FAILED,
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    txContract.getTransactionStatus.mockResolvedValue('failed');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.recoverTransaction.mockResolvedValue(undefined);
    transactionRepo.save.mockResolvedValue({
      ...tx,
      state: TransactionState.ROLLED_BACK,
    });

    const result = await service.recover(3, 'buyer-1', {
      strategy: 'rollback',
    });

    expect(txContract.recoverTransaction).toHaveBeenCalledWith(303, 'rollback');
    expect(result.state).toBe(TransactionState.ROLLED_BACK);
  });

  describe('estimateGas caching', () => {
    beforeEach(() => {
      transactionRepo.save.mockImplementation((tx) => Promise.resolve(tx));
      txContract.getTransactionStatus.mockResolvedValue('pending');
      txContract.getTransactionEvents.mockResolvedValue([]);
    });

    it('estimates gas on cache miss, caches the result, and returns cachedAt/expiresAt', async () => {
      const tx = createMockTransaction({
        id: 4,
        contractTxId: '404',
        state: TransactionState.PENDING,
      });

      transactionRepo.findOne.mockResolvedValue(tx);
      txContract.getTransactionStatus.mockResolvedValue('pending');
      txContract.getTransactionEvents.mockResolvedValue([]);
      txContract.estimateTransactionGas.mockResolvedValue(12345);
      cacheManager.get.mockResolvedValue(null);

      const result = await service.estimateGas(4, 'buyer-1');

      expect(txContract.estimateTransactionGas).toHaveBeenCalledWith(404);
      expect(cacheManager.get).toHaveBeenCalledWith('tx-gas-estimate:4:404');
      expect(cacheManager.set).toHaveBeenCalled();
      const setCall = cacheManager.set.mock.calls[0] as [
        string,
        { estimatedGas: number; cachedAt: string; expiresAt: string },
        number,
      ];
      expect(setCall[0]).toBe('tx-gas-estimate:4:404');
      expect(setCall[1].estimatedGas).toBe(12345);
      expect(typeof setCall[1].cachedAt).toBe('string');
      expect(typeof setCall[1].expiresAt).toBe('string');
      expect(setCall[2]).toBe(30000);

      expect(result.id).toBe(4);
      expect(result.contractTxId).toBe('404');
      expect(result.estimatedGas).toBe(12345);
      expect(typeof result.cachedAt).toBe('string');
      expect(typeof result.expiresAt).toBe('string');
      expect(new Date(result.cachedAt).getTime()).toBeLessThanOrEqual(
        new Date(result.expiresAt).getTime(),
      );
    });

    it('returns cached estimate on cache hit without calling contract', async () => {
      const tx = createMockTransaction({
        id: 4,
        contractTxId: '404',
        state: TransactionState.PENDING,
      });

      transactionRepo.findOne.mockResolvedValue(tx);
      const cachedData = {
        estimatedGas: 8888,
        cachedAt: '2026-11-20T00:00:00.000Z',
        expiresAt: '2026-11-20T00:00:30.000Z',
      };
      cacheManager.get.mockResolvedValue(cachedData);

      const result = await service.estimateGas(4, 'buyer-1');

      expect(cacheManager.get).toHaveBeenCalledWith('tx-gas-estimate:4:404');
      expect(txContract.estimateTransactionGas).not.toHaveBeenCalled();
      expect(result).toEqual({
        id: 4,
        contractTxId: '404',
        estimatedGas: 8888,
        cachedAt: '2026-11-20T00:00:00.000Z',
        expiresAt: '2026-11-20T00:00:30.000Z',
      });
    });

    it('uses configurable TTL from configService when set', async () => {
      const tx = createMockTransaction({
        id: 4,
        contractTxId: '404',
        state: TransactionState.PENDING,
      });

      transactionRepo.findOne.mockResolvedValue(tx);
      txContract.estimateTransactionGas.mockResolvedValue(12345);
      cacheManager.get.mockResolvedValue(null);
      configService.get.mockImplementation((key: string) => {
        if (key === 'TRANSACTION_GAS_ESTIMATE_TTL_SECONDS') return 15;
        return undefined;
      });

      await service.estimateGas(4, 'buyer-1');

      expect(cacheManager.set).toHaveBeenCalledWith(
        'tx-gas-estimate:4:404',
        expect.any(Object),
        15000,
      );
    });

    it('invalidates cached gas estimate when transaction state changes', async () => {
      const tx = createMockTransaction({
        id: 8,
        contractTxId: '808',
        state: TransactionState.PENDING,
        buyerId: 'buyer-1',
        sellerId: 'seller-1',
      });

      transactionRepo.findOne.mockResolvedValue({ ...tx });
      txContract.getTransactionStatus.mockResolvedValue('pending');
      txContract.getTransactionEvents.mockResolvedValue([]);
      txContract.cancelTransaction.mockResolvedValue(undefined);
      transactionRepo.save.mockImplementation((saved) =>
        Promise.resolve({ ...saved }),
      );

      await service.cancel(8, 'buyer-1', { reason: 'user cancelled' });

      expect(cacheManager.del).toHaveBeenCalledWith('tx-gas-estimate:8:808');
    });
  });

  it('adds signatures to operation results', async () => {
    const tx = createMockTransaction({
      id: 5,
      contractTxId: '505',
      state: TransactionState.PENDING,
      operationResults: {},
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.addSignature.mockResolvedValue(undefined);
    transactionRepo.save.mockResolvedValue(tx);

    const result = await service.addSignature(5, 'buyer-1', 'sig');

    expect(result.operationResults?.signatures).toEqual(['buyer-1']);
  });

  it('creates batch transactions', async () => {
    usersService.findById.mockResolvedValue({
      id: 'admin-1',
      role: UserRole.ADMIN,
    });
    txContract.batchCreateTransactions.mockResolvedValue([1, 2]);
    transactionRepo.create
      .mockReturnValueOnce({ contractTxId: '1' })
      .mockReturnValueOnce({ contractTxId: '2' });
    transactionRepo.save.mockResolvedValue([
      { contractTxId: '1' },
      { contractTxId: '2' },
    ]);

    const result = await service.batchCreate('admin-1', {
      blueprints: [
        {
          creatorId: 'admin-1',
          sellerId: 'seller-1',
          nftContractId: 'C1',
          nftTokenId: '1',
          amount: 10,
        },
        {
          creatorId: 'admin-1',
          sellerId: 'seller-2',
          nftContractId: 'C2',
          nftTokenId: '2',
          amount: 20,
        },
      ],
    });

    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);
  });

  it('rejects non admin/creator batch requests', async () => {
    usersService.findById.mockResolvedValue({
      id: 'user-1',
      role: UserRole.USER,
    });

    await expect(
      service.assertCanUseBatch('user-1', [
        {
          creatorId: 'other-user',
          sellerId: 'seller-1',
          nftContractId: 'C1',
          nftTokenId: '1',
          amount: 10,
        },
      ]),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('returns quick status payload', async () => {
    const tx = createMockTransaction({
      id: 6,
      contractTxId: '606',
      state: TransactionState.PENDING,
      contractState: 'pending',
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    transactionRepo.save.mockResolvedValue(tx);

    const result = await service.getQuickStatus(6, 'buyer-1');

    expect(result.id).toBe(6);
    expect(result.contractState).toBe('pending');
  });

  it('creates and executes a listing purchase', async () => {
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      price: 5,
      currency: 'XLM',
      status: 'ACTIVE',
    });

    txContract.createTransaction.mockResolvedValue(707);
    txContract.addOperation.mockResolvedValue(undefined);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });

    const tx = createMockTransaction({
      id: 7,
      contractTxId: '707',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '5',
      currency: 'XLM',
      state: TransactionState.PENDING,
    });

    transactionRepo.create.mockReturnValue(tx);
    transactionRepo.save.mockResolvedValue({
      ...tx,
      contractState: 'pending',
    });
    transactionRepo.findOne.mockResolvedValue(tx);
    usersService.findById.mockResolvedValue({ id: 'buyer-1' });
    nftRepo.findOne.mockResolvedValue(null);

    const result = await service.createAndExecuteListingPurchase(
      'listing-1',
      'buyer-1',
    );

    expect(result.contractTxId).toBe('707');
  });

  it('creates and executes an auction settlement', async () => {
    auctionRepo.findOne.mockResolvedValue({
      id: 'auction-1',
      sellerId: 'seller-1',
      nftContractId: 'C2',
      nftTokenId: '11',
    });

    txContract.createTransaction.mockResolvedValue(808);
    txContract.addOperation.mockResolvedValue(undefined);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });

    const tx = createMockTransaction({
      id: 8,
      contractTxId: '808',
      buyerId: 'buyer-2',
      sellerId: 'seller-1',
      nftContractId: 'C2',
      nftTokenId: '11',
      amount: '15',
      currency: 'XLM',
      state: TransactionState.PENDING,
    });

    transactionRepo.create.mockReturnValue(tx);
    transactionRepo.save
      .mockResolvedValueOnce(tx)
      .mockResolvedValueOnce(tx)
      .mockResolvedValue({ ...tx, state: TransactionState.COMPLETED });
    transactionRepo.findOne.mockResolvedValue(tx);
    usersService.findById.mockResolvedValue({ id: 'buyer-2' });
    nftRepo.findOne.mockResolvedValue(null);

    const result = await service.createAndExecuteAuctionSettlement(
      'auction-1',
      'buyer-2',
      15,
    );

    expect(result.contractTxId).toBe('808');
  });

  describe('batchExecute (#813)', () => {
    const makeBatch = () => {
      const txA = createMockTransaction({
        id: 10,
        contractTxId: '1001',
        buyerId: 'buyer-1',
        sellerId: 'seller-1',
        state: TransactionState.PENDING,
      });
      const txB = createMockTransaction({
        id: 11,
        contractTxId: '1002',
        buyerId: 'buyer-1',
        sellerId: 'seller-2',
        state: TransactionState.PENDING,
      });
      transactionRepo.find.mockResolvedValue([txA, txB]);
      transactionRepo.save.mockImplementation((tx: Transaction) =>
        Promise.resolve(tx),
      );
      return { txA, txB };
    };

    it('marks every transaction COMPLETED when the whole batch succeeds', async () => {
      makeBatch();
      txContract.batchExecuteTransactions.mockResolvedValue({
        total_transactions: 2,
        succeeded: 2,
        failed: 0,
        result_ids: [1001, 1002],
      });

      const result = await service.batchExecute('buyer-1', {
        ids: [10, 11],
        maxGas: 1000,
      });

      expect(result).toEqual([
        { id: 10, state: TransactionState.COMPLETED },
        { id: 11, state: TransactionState.COMPLETED },
      ]);
    });

    it('marks only the failed item FAILED for mixed success/failure (non-retryable)', async () => {
      makeBatch();
      txContract.batchExecuteTransactions.mockResolvedValue({
        total_transactions: 2,
        succeeded: 1,
        failed: 1,
        result_ids: [1001],
      });
      txContract.getTransactionStatus.mockResolvedValue('failed');

      const result = await service.batchExecute('buyer-1', {
        ids: [10, 11],
        maxGas: 1000,
      });

      expect(result[0]).toEqual({ id: 10, state: TransactionState.COMPLETED });
      expect(result[1]?.id).toBe(11);
      expect(result[1]?.state).toBe(TransactionState.FAILED);
      expect(result[1]?.errorReason).toEqual(
        expect.stringContaining('batch execution'),
      );
      expect(txContract.getTransactionData).not.toHaveBeenCalled();
      expect(retryQueueService.enqueueRetry).not.toHaveBeenCalled();
    });

    it('enqueues a retryable failure to the retry queue as PENDING_RETRY', async () => {
      makeBatch();
      txContract.batchExecuteTransactions.mockResolvedValue({
        result_ids: [1001],
      });
      txContract.getTransactionStatus.mockResolvedValue('network timeout');
      txContract.getTransactionData.mockResolvedValue({
        xdr: 'mock-xdr',
        data: {},
      });
      retryQueueService.enqueueRetry.mockResolvedValue({
        retryId: 'retry-1',
      });

      const result = await service.batchExecute('buyer-1', {
        ids: [10, 11],
        maxGas: 1000,
      });

      const failedItem = result.find((r) => r.id === 11);
      expect(failedItem?.state).toBe(TransactionState.PENDING_RETRY);
      expect(retryQueueService.enqueueRetry).toHaveBeenCalledWith(
        11,
        '1002',
        'mock-xdr',
        undefined,
        expect.stringContaining('network timeout'),
        expect.objectContaining({ batch: true, callerId: 'buyer-1' }),
      );
    });

    it('leaves local transaction states unchanged when the whole batch call throws', async () => {
      const { txA, txB } = makeBatch();
      txContract.batchExecuteTransactions.mockRejectedValue(
        new Error('Soroban RPC unavailable'),
      );

      await expect(
        service.batchExecute('buyer-1', { ids: [10, 11], maxGas: 1000 }),
      ).rejects.toThrow();

      expect(transactionRepo.save).not.toHaveBeenCalled();
      expect(txA.state).toBe(TransactionState.PENDING);
      expect(txB.state).toBe(TransactionState.PENDING);
    });
  });

  it('returns cached user history when present', async () => {
    cacheManager.get.mockResolvedValueOnce({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
    });

    const result = await service.getTransactionsForUser('user-1', {});

    expect(result.total).toBe(0);
    expect(transactionRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  // New tests for payment methods

  it('creates off-chain payment transaction', async () => {
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      price: 5,
      currency: 'USD',
      status: 'ACTIVE',
    });

    const tx = createMockTransaction({
      id: 9,
      contractTxId: 'offchain_123456_listing-1',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '5',
      currency: 'USD',
      state: TransactionState.PENDING,
      metadata: {
        listingId: 'listing-1',
        paymentMethod: PaymentMethod.CREDIT_CARD,
        stripePaymentIntentId: 'pi_123456789',
        paymentType: 'offchain',
      },
    });

    transactionRepo.create.mockReturnValue(tx);
    transactionRepo.save.mockResolvedValue(tx);

    const result = await service.createOffchainPaymentTransaction(
      'listing-1',
      'buyer-1',
      {
        amount: 5,
        paymentMethod: PaymentMethod.CREDIT_CARD,
        stripePaymentIntentId: 'pi_123456789',
      },
    );

    expect(result.state).toBe(TransactionState.PENDING);
    expect(result.metadata?.paymentMethod).toBe(PaymentMethod.CREDIT_CARD);
  });

  it('creates bundle purchase transaction', async () => {
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      price: 100,
      currency: 'XLM',
      status: 'ACTIVE',
    });

    listingRepo.find.mockResolvedValue([
      { id: 'item-1', price: 50, status: 'ACTIVE' },
      { id: 'item-2', price: 50, status: 'ACTIVE' },
    ]);

    txContract.createTransaction.mockResolvedValue(909);
    txContract.addOperation.mockResolvedValue(undefined);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });

    const tx = createMockTransaction({
      id: 10,
      contractTxId: '909',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '95',
      currency: 'XLM',
      state: TransactionState.PENDING,
      metadata: {
        listingId: 'listing-1',
        bundleItemIds: ['item-1', 'item-2'],
        discountPercentage: 5,
        paymentMethod: PaymentMethod.BUNDLE,
      },
    });

    transactionRepo.create.mockReturnValue(tx);
    transactionRepo.save
      .mockResolvedValueOnce(tx)
      .mockResolvedValueOnce(tx)
      .mockResolvedValue({ ...tx, state: TransactionState.COMPLETED });
    transactionRepo.findOne.mockResolvedValue(tx);
    usersService.findById.mockResolvedValue({ id: 'buyer-1' });
    nftRepo.findOne.mockResolvedValue(null);

    const result = await service.createAndExecuteBundlePurchase(
      'listing-1',
      'buyer-1',
      {
        amount: 95,
        paymentMethod: PaymentMethod.BUNDLE,
        bundleItemIds: ['item-1', 'item-2'],
        discountPercentage: 5,
      },
    );

    expect(result.contractTxId).toBe('909');
  });

  it('confirms off-chain payment successfully', async () => {
    const tx = createMockTransaction({
      id: 11,
      contractTxId: 'offchain_123456_listing-1',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '5',
      currency: 'USD',
      state: TransactionState.PENDING,
      metadata: {
        listingId: 'listing-1',
        stripePaymentIntentId: 'pi_123456789',
        paymentType: 'offchain',
      },
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });
    transactionRepo.save
      .mockResolvedValueOnce({ ...tx, state: TransactionState.EXECUTING })
      .mockResolvedValueOnce({ ...tx, state: TransactionState.EXECUTING })
      .mockResolvedValue({ ...tx, state: TransactionState.COMPLETED });
    usersService.findById.mockResolvedValue({ id: 'buyer-1' });
    nftRepo.findOne.mockResolvedValue(null);
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      status: 'ACTIVE',
    });
    listingRepo.save.mockResolvedValue({ id: 'listing-1', status: 'SOLD' });

    const result = await service.confirmOffchainPayment(
      'pi_123456789',
      'succeeded',
      { paymentConfirmedAt: new Date().toISOString() },
    );

    expect(result.state).toBe(TransactionState.COMPLETED);
  });

  it('handles off-chain payment failure', async () => {
    const tx = createMockTransaction({
      id: 12,
      contractTxId: 'offchain_123456_listing-1',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '5',
      currency: 'USD',
      state: TransactionState.PENDING,
      metadata: {
        listingId: 'listing-1',
        stripePaymentIntentId: 'pi_123456789',
        paymentType: 'offchain',
      },
    });

    transactionRepo.findOne.mockResolvedValue(tx);
    transactionRepo.save.mockResolvedValue({
      ...tx,
      state: TransactionState.FAILED,
      errorReason: 'Payment failed or cancelled',
    });

    const result = await service.confirmOffchainPayment(
      'pi_123456789',
      'failed',
    );

    expect(result.state).toBe(TransactionState.FAILED);
    expect(result.errorReason).toBe('Payment failed or cancelled');
  });

  it('creates and executes listing purchase with payment method', async () => {
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      price: 5,
      currency: 'XLM',
      status: 'ACTIVE',
    });

    txContract.createTransaction.mockResolvedValue(1010);
    txContract.addOperation.mockResolvedValue(undefined);
    txContract.getTransactionStatus.mockResolvedValue('pending');
    txContract.getTransactionEvents.mockResolvedValue([]);
    txContract.executeTransaction.mockResolvedValue({ status: 'completed' });

    const tx = createMockTransaction({
      id: 13,
      contractTxId: '1010',
      buyerId: 'buyer-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      amount: '5',
      currency: 'XLM',
      state: TransactionState.PENDING,
      metadata: {
        source: 'listing',
        paymentMethod: PaymentMethod.XLM,
      },
    });

    transactionRepo.create.mockReturnValue(tx);
    transactionRepo.save
      .mockResolvedValueOnce(tx)
      .mockResolvedValueOnce(tx)
      .mockResolvedValue({ ...tx, state: TransactionState.COMPLETED });
    transactionRepo.findOne.mockResolvedValue(tx);
    usersService.findById.mockResolvedValue({ id: 'buyer-1' });
    nftRepo.findOne.mockResolvedValue(null);

    const result = await service.createAndExecuteListingPurchaseWithPayment(
      'listing-1',
      'buyer-1',
      PaymentMethod.XLM,
      undefined,
      1000,
    );

    expect(result.contractTxId).toBe('1010');
  });

  it('throws error for off-chain payment with wrong method', async () => {
    listingRepo.findOne.mockResolvedValue({
      id: 'listing-1',
      sellerId: 'seller-1',
      nftContractId: 'C1',
      nftTokenId: '10',
      price: 5,
      currency: 'XLM',
      status: 'ACTIVE',
    });

    await expect(
      service.createAndExecuteListingPurchaseWithPayment(
        'listing-1',
        'buyer-1',
        PaymentMethod.CREDIT_CARD,
      ),
    ).rejects.toThrow(
      'For CREDIT_CARD payments, use createOffchainPaymentTransaction',
    );
  });
});
