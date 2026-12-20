import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { createHash } from 'crypto';
import { of, throwError } from 'rxjs';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import type { IdempotencyStoreService } from './idempotency-store.service';
import type { DistributedLockService } from '../locks/distributed-lock.service';

describe('IdempotencyInterceptor', () => {
  let interceptor: IdempotencyInterceptor;

  const store = {
    get: jest.fn(),
    set: jest.fn(),
  };

  const lock = {
    acquire: jest.fn(),
    release: jest.fn(),
  };

  const makeContext = (
    overrides: {
      headers?: Record<string, string>;
      body?: unknown;
      user?: { userId?: string };
      ip?: string;
      method?: string;
      originalUrl?: string;
    } = {},
  ) => {
    const req = {
      headers: overrides.headers ?? {},
      body: overrides.body ?? {},
      user: overrides.user,
      ip: overrides.ip ?? '127.0.0.1',
      method: overrides.method ?? 'POST',
      originalUrl: overrides.originalUrl ?? '/orders',
    };
    const res = { statusCode: 201 };

    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;

    return context;
  };

  const makeHandler = (
    result: unknown,
    options: { error?: unknown } = {},
  ): CallHandler => ({
    handle: jest.fn(() =>
      options.error ? throwError(() => options.error) : of(result),
    ),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    interceptor = new IdempotencyInterceptor(
      store as unknown as IdempotencyStoreService,
      lock as unknown as DistributedLockService,
    );
  });

  it('runs the handler normally when no Idempotency-Key header is present', async () => {
    const handler = makeHandler({ id: 'order-1' });
    const context = makeContext();

    const result = await interceptor.intercept(context, handler);

    expect(store.get).not.toHaveBeenCalled();
    await expect(
      new Promise((resolve) => result.subscribe(resolve)),
    ).resolves.toEqual({ id: 'order-1' });
  });

  it('replays the stored response for a repeated key with an identical body', async () => {
    const body = { amount: '100' };
    store.get.mockResolvedValue({
      userId: 'user-1',
      route: 'x',
      requestHash: createHash('sha256')
        .update(JSON.stringify(body))
        .digest('hex'),
      status: 201,
      body: { id: 'order-1' },
    });
    const handler = makeHandler({ id: 'order-should-not-run' });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-1' },
      body,
      user: { userId: 'user-1' },
    });

    const result = await interceptor.intercept(context, handler);

    expect(lock.acquire).not.toHaveBeenCalled();
    await expect(
      new Promise((resolve) => result.subscribe(resolve)),
    ).resolves.toEqual({ id: 'order-1' });
  });

  it('returns 422 when the same key arrives with a different payload', async () => {
    store.get.mockResolvedValue({
      userId: 'user-1',
      route: 'x',
      requestHash: 'some-other-hash',
      status: 201,
      body: { id: 'order-1' },
    });
    const handler = makeHandler({ id: 'order-2' });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-1' },
      body: { amount: '999' },
      user: { userId: 'user-1' },
    });

    await expect(
      interceptor.intercept(context, handler),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('returns 409 when the same key is already being processed (in-flight lock held)', async () => {
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue(null);
    const handler = makeHandler({ id: 'order-2' });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-1' },
      user: { userId: 'user-1' },
    });

    await expect(
      interceptor.intercept(context, handler),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(handler.handle).not.toHaveBeenCalled();
  });

  it('runs the handler, stores the result, and releases the lock on a fresh key', async () => {
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-abc');
    const handler = makeHandler({ id: 'order-3' });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-2' },
      body: { amount: '50' },
      user: { userId: 'user-1' },
    });

    const result = await interceptor.intercept(context, handler);
    await expect(
      new Promise((resolve) => result.subscribe(resolve)),
    ).resolves.toEqual({ id: 'order-3' });

    expect(store.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: 201, body: { id: 'order-3' } }),
      86400,
    );
    expect(lock.release).toHaveBeenCalledWith(
      expect.stringContaining('idempotency-lock:'),
      'token-abc',
    );
  });

  it('stores an HttpException outcome too, so it replays identically next time', async () => {
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-xyz');
    const error = new ConflictException('duplicate on-chain submission');
    const handler = makeHandler(undefined, { error });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-3' },
      body: { amount: '50' },
      user: { userId: 'user-1' },
    });

    await expect(interceptor.intercept(context, handler)).rejects.toThrow(
      error,
    );

    expect(store.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: 409 }),
      86400,
    );
    expect(lock.release).toHaveBeenCalledWith(expect.any(String), 'token-xyz');
  });

  it('does not cache a non-HttpException (infrastructure) failure, and still releases the lock', async () => {
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-infra');
    const handler = makeHandler(undefined, { error: new Error('ECONNRESET') });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-4' },
      body: { amount: '50' },
      user: { userId: 'user-1' },
    });

    await expect(interceptor.intercept(context, handler)).rejects.toThrow(
      'ECONNRESET',
    );

    expect(store.set).not.toHaveBeenCalled();
    expect(lock.release).toHaveBeenCalledWith(
      expect.any(String),
      'token-infra',
    );
  });

  it('treats an expired (evicted) key as fresh and proceeds normally', async () => {
    // Redis TTL expiry just means store.get() returns null again.
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-fresh');
    const handler = makeHandler({ id: 'order-4' });
    const context = makeContext({
      headers: { 'idempotency-key': 'key-1' },
      body: { amount: '50' },
      user: { userId: 'user-1' },
    });

    const result = await interceptor.intercept(context, handler);

    await expect(
      new Promise((resolve) => result.subscribe(resolve)),
    ).resolves.toEqual({ id: 'order-4' });
  });

  it('scopes the record by the exact request URL so two different resources never collide', async () => {
    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-a');
    const handler = makeHandler({ id: 'executed-a' });
    const contextA = makeContext({
      headers: { 'idempotency-key': 'same-key' },
      user: { userId: 'user-1' },
      originalUrl: '/orders/order-A/execute',
    });

    await interceptor.intercept(contextA, handler);
    const [keyA] = store.set.mock.calls[0] as [string];

    store.get.mockResolvedValue(null);
    lock.acquire.mockResolvedValue('token-b');
    const contextB = makeContext({
      headers: { 'idempotency-key': 'same-key' },
      user: { userId: 'user-1' },
      originalUrl: '/orders/order-B/execute',
    });
    await interceptor.intercept(contextB, makeHandler({ id: 'executed-b' }));
    const [keyB] = store.set.mock.calls[1] as [string];

    expect(keyA).not.toEqual(keyB);
  });
});
