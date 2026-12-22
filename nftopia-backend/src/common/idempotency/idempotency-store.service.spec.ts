import type { ConfigService } from '@nestjs/config';
import { IdempotencyStoreService } from './idempotency-store.service';

const redisGet = jest.fn();
const redisSet = jest.fn();
const redisQuit = jest.fn().mockResolvedValue(undefined);

jest.mock('ioredis', () =>
  jest.fn().mockImplementation(() => ({
    get: redisGet,
    set: redisSet,
    quit: redisQuit,
  })),
);

describe('IdempotencyStoreService', () => {
  let service: IdempotencyStoreService;

  const config = { get: jest.fn().mockReturnValue(undefined) };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new IdempotencyStoreService(config as unknown as ConfigService);
  });

  it('returns null when no record exists for the key', async () => {
    redisGet.mockResolvedValue(null);

    const result = await service.get('k1');

    expect(result).toBeNull();
    expect(redisGet).toHaveBeenCalledWith('idempotency:k1');
  });

  it('round-trips a stored record through JSON', async () => {
    const record = {
      userId: 'user-1',
      route: 'POST:/orders',
      requestHash: 'abc',
      status: 201,
      body: { id: 'order-1' },
    };
    redisGet.mockResolvedValue(JSON.stringify(record));

    const result = await service.get('k1');

    expect(result).toEqual(record);
  });

  it('sets a record with the given TTL under the prefixed key', async () => {
    const record = {
      userId: 'user-1',
      route: 'POST:/orders',
      requestHash: 'abc',
      status: 201,
      body: { id: 'order-1' },
    };

    await service.set('k1', record, 86400);

    expect(redisSet).toHaveBeenCalledWith(
      'idempotency:k1',
      JSON.stringify(record),
      'EX',
      86400,
    );
  });
});
