import { ConflictException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  BULK_RETRY_DLQ_BATCH_SIZE,
  BULK_RETRY_DLQ_DEFAULT_LIMIT,
  BULK_RETRY_DLQ_LOCK_KEY,
  BULK_RETRY_DLQ_LOCK_TTL_MS,
  BULK_RETRY_DLQ_MAX_LIMIT,
  BulkRetryDlqDto,
  TransactionRetryController,
} from './transaction-retry.controller';
import { TransactionRetryQueueService } from './transaction-retry-queue.service';
import { TransactionRetry } from './entities/transaction-retry.entity';
import { DistributedLockService } from '../../common/locks/distributed-lock.service';

describe('BulkRetryDlqDto validation (#741)', () => {
  it('accepts a limit within range', async () => {
    const dto = plainToInstance(BulkRetryDlqDto, { limit: 10 });
    expect(await validate(dto)).toEqual([]);
  });

  it('accepts a missing limit', async () => {
    const dto = plainToInstance(BulkRetryDlqDto, {});
    expect(await validate(dto)).toEqual([]);
  });

  it('rejects a limit above the documented cap', async () => {
    const dto = plainToInstance(BulkRetryDlqDto, {
      limit: BULK_RETRY_DLQ_MAX_LIMIT + 1,
    });
    const errors = await validate(dto);
    expect(errors.find((e) => e.property === 'limit')).toBeDefined();
  });

  it('rejects a non-positive limit', async () => {
    const dto = plainToInstance(BulkRetryDlqDto, { limit: 0 });
    const errors = await validate(dto);
    expect(errors.find((e) => e.property === 'limit')).toBeDefined();
  });
});

describe('TransactionRetryController.bulkRetryDlq (#741)', () => {
  let controller: TransactionRetryController;
  let retryQueueService: jest.Mocked<TransactionRetryQueueService>;
  let lockService: jest.Mocked<DistributedLockService>;

  const dlqEntry = (retryId: string) =>
    ({ retryId }) as unknown as TransactionRetry;

  beforeEach(() => {
    retryQueueService = {
      getDlqEntries: jest.fn(),
      retryDlqEntry: jest.fn(),
    } as unknown as jest.Mocked<TransactionRetryQueueService>;

    lockService = {
      acquire: jest.fn(),
      release: jest.fn(),
    } as unknown as jest.Mocked<DistributedLockService>;

    controller = new TransactionRetryController(retryQueueService, lockService);
  });

  it('rejects a concurrent bulk retry while one is already in progress', async () => {
    lockService.acquire.mockResolvedValueOnce(null);

    await expect(controller.bulkRetryDlq({})).rejects.toThrow(
      ConflictException,
    );
    expect(retryQueueService.getDlqEntries).not.toHaveBeenCalled();
  });

  it('acquires and releases the bulk-retry lock around a normal invocation', async () => {
    lockService.acquire.mockResolvedValueOnce('token-1');
    retryQueueService.getDlqEntries.mockResolvedValueOnce([[], 0]);

    await controller.bulkRetryDlq({});

    expect(lockService.acquire).toHaveBeenCalledWith(
      BULK_RETRY_DLQ_LOCK_KEY,
      BULK_RETRY_DLQ_LOCK_TTL_MS,
    );
    expect(lockService.release).toHaveBeenCalledWith(
      BULK_RETRY_DLQ_LOCK_KEY,
      'token-1',
    );
  });

  it('releases the lock even when processing throws', async () => {
    lockService.acquire.mockResolvedValueOnce('token-1');
    retryQueueService.getDlqEntries.mockRejectedValueOnce(new Error('db down'));

    await expect(controller.bulkRetryDlq({})).rejects.toThrow('db down');
    expect(lockService.release).toHaveBeenCalledWith(
      BULK_RETRY_DLQ_LOCK_KEY,
      'token-1',
    );
  });

  it('defaults to the documented limit when none is given', async () => {
    lockService.acquire.mockResolvedValueOnce('token-1');
    retryQueueService.getDlqEntries.mockResolvedValueOnce([[], 0]);

    await controller.bulkRetryDlq({});

    expect(retryQueueService.getDlqEntries).toHaveBeenCalledWith(
      BULK_RETRY_DLQ_DEFAULT_LIMIT,
      0,
    );
  });

  it('returns a per-entry result for every DLQ entry, including partial failures', async () => {
    lockService.acquire.mockResolvedValueOnce('token-1');
    const entries = [dlqEntry('r1'), dlqEntry('r2'), dlqEntry('r3')];
    retryQueueService.getDlqEntries.mockResolvedValueOnce([
      entries,
      entries.length,
    ]);
    retryQueueService.retryDlqEntry
      .mockResolvedValueOnce(dlqEntry('r1'))
      .mockRejectedValueOnce(new Error('already active'))
      .mockResolvedValueOnce(dlqEntry('r3'));

    const response = await controller.bulkRetryDlq({});

    expect(response.results).toEqual([
      { retryId: 'r1', success: true, data: { retryId: 'r1' } },
      { retryId: 'r2', success: false, error: 'already active' },
      { retryId: 'r3', success: true, data: { retryId: 'r3' } },
    ]);
    expect(response.message).toBe('Bulk retry initiated for 3 DLQ entries');
  });

  it('processes entries in batches of the documented size', async () => {
    lockService.acquire.mockResolvedValueOnce('token-1');
    const entryCount = BULK_RETRY_DLQ_BATCH_SIZE * 2 + 1;
    const entries = Array.from({ length: entryCount }, (_, i) =>
      dlqEntry(`r${i}`),
    );
    retryQueueService.getDlqEntries.mockResolvedValueOnce([
      entries,
      entries.length,
    ]);

    let maxConcurrent = 0;
    let inFlight = 0;
    retryQueueService.retryDlqEntry.mockImplementation(async (retryId) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return dlqEntry(retryId);
    });

    const response = await controller.bulkRetryDlq({});

    expect(response.results).toHaveLength(entryCount);
    expect(maxConcurrent).toBeLessThanOrEqual(BULK_RETRY_DLQ_BATCH_SIZE);
  });
});
