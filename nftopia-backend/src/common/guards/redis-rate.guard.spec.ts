import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { RedisRateGuard } from './redis-rate.guard';

const consumeMock = jest.fn();

jest.mock('ioredis', () => jest.fn().mockImplementation(() => ({})));
jest.mock('rate-limiter-flexible', () => ({
  RateLimiterRedis: jest.fn().mockImplementation(() => ({
    consume: consumeMock,
  })),
}));

describe('RedisRateGuard', () => {
  let guard: RedisRateGuard;

  const config = {
    get: jest.fn(),
  };

  const makeContext = (
    overrides: {
      ip?: string;
      forwardedFor?: string;
    } = {},
  ) => {
    const req = {
      ip: overrides.ip ?? '203.0.113.5',
      headers: overrides.forwardedFor
        ? { 'x-forwarded-for': overrides.forwardedFor }
        : {},
      connection: { remoteAddress: '10.0.0.1' },
    };
    const res = { setHeader: jest.fn() };

    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ExecutionContext;

    return { context, req, res };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    config.get.mockReturnValue(undefined);
    guard = new RedisRateGuard(config as unknown as ConfigService);
  });

  it('keys the limiter by req.ip, not by the spoofable X-Forwarded-For header (#810)', async () => {
    consumeMock.mockResolvedValue({ remainingPoints: 99, msBeforeNext: 0 });
    const { context } = makeContext({
      ip: '203.0.113.5',
      forwardedFor: '1.2.3.4',
    });

    await guard.canActivate(context);

    expect(consumeMock).toHaveBeenCalledWith('203.0.113.5', 1);
  });

  it('rotating X-Forwarded-For on successive requests does not create a new bucket', async () => {
    consumeMock.mockResolvedValue({ remainingPoints: 99, msBeforeNext: 0 });

    await guard.canActivate(
      makeContext({ ip: '203.0.113.5', forwardedFor: '1.1.1.1' }).context,
    );
    await guard.canActivate(
      makeContext({ ip: '203.0.113.5', forwardedFor: '9.9.9.9' }).context,
    );

    expect(consumeMock).toHaveBeenNthCalledWith(1, '203.0.113.5', 1);
    expect(consumeMock).toHaveBeenNthCalledWith(2, '203.0.113.5', 1);
  });

  it('falls back to the socket address when req.ip is unset', async () => {
    consumeMock.mockResolvedValue({ remainingPoints: 99, msBeforeNext: 0 });
    const { context } = makeContext({ ip: '' });

    await guard.canActivate(context);

    expect(consumeMock).toHaveBeenCalledWith('10.0.0.1', 1);
  });

  it('allows an under-limit request and sets rate limit headers', async () => {
    consumeMock.mockResolvedValue({ remainingPoints: 42, msBeforeNext: 0 });
    const { context, res } = makeContext();

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', '100');
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '42');
  });

  it('rejects an over-limit request with 429 and sets Retry-After', async () => {
    consumeMock.mockRejectedValue({ remainingPoints: 0, msBeforeNext: 3000 });
    const { context, res } = makeContext();

    let caught: unknown;
    try {
      await guard.canActivate(context);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '3');
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '0');
  });
});
