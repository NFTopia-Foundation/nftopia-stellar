import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SocialFollowRateLimitGuard } from './social-follow-rate-limit.guard';
import type { RateLimiterClient } from './rate-limiter-client.interface';

describe('SocialFollowRateLimitGuard', () => {
  let guard: SocialFollowRateLimitGuard;

  const limiter: jest.Mocked<RateLimiterClient> = {
    consume: jest.fn(),
  };

  const config = {
    get: jest.fn(),
  };

  const makeContext = (
    overrides: { user?: { userId?: string }; ip?: string } = {},
  ) => {
    const req = {
      user: overrides.user,
      ip: overrides.ip ?? '127.0.0.1',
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
    config.get.mockImplementation((key: string) => {
      if (key === 'SOCIAL_FOLLOW_RATE_LIMIT_POINTS') return 30;
      return undefined;
    });

    guard = new SocialFollowRateLimitGuard(
      limiter,
      config as unknown as ConfigService,
    );
  });

  it('allows an under-limit follow and sets rate limit headers', async () => {
    limiter.consume.mockResolvedValue({ remainingPoints: 29, msBeforeNext: 0 });
    const { context, res } = makeContext({ user: { userId: 'user-1' } });

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', '30');
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '29');
  });

  it('rejects follow spam beyond the limit with 429 and Retry-After', async () => {
    limiter.consume.mockRejectedValue({
      remainingPoints: 0,
      msBeforeNext: 120000,
    });
    const { context, res } = makeContext({ user: { userId: 'user-1' } });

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
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '120');
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', '0');
  });

  it('keys the limiter by the authenticated user id, with its own key prefix (independent of the global IP limiter)', async () => {
    limiter.consume.mockResolvedValue({ remainingPoints: 29, msBeforeNext: 0 });
    const { context } = makeContext({ user: { userId: 'user-42' } });

    await guard.canActivate(context);

    expect(limiter.consume).toHaveBeenCalledWith('user:user-42', 1);
  });

  it('falls back to IP keying when no authenticated user is present', async () => {
    limiter.consume.mockResolvedValue({ remainingPoints: 29, msBeforeNext: 0 });
    const { context } = makeContext({ ip: '203.0.113.5' });

    await guard.canActivate(context);

    expect(limiter.consume).toHaveBeenCalledWith('ip:203.0.113.5', 1);
  });

  it('allows a request again once the window resets (limiter reports remainingPoints back at full budget)', async () => {
    limiter.consume.mockRejectedValueOnce({
      remainingPoints: 0,
      msBeforeNext: 1000,
    });
    const { context: firstContext } = makeContext({
      user: { userId: 'user-1' },
    });
    await expect(guard.canActivate(firstContext)).rejects.toThrow(
      HttpException,
    );

    limiter.consume.mockResolvedValueOnce({
      remainingPoints: 29,
      msBeforeNext: 0,
    });
    const { context: secondContext } = makeContext({
      user: { userId: 'user-1' },
    });
    await expect(guard.canActivate(secondContext)).resolves.toBe(true);
  });

  it('defaults to 30 points per 600s when unconfigured', () => {
    config.get.mockReturnValue(undefined);

    const defaultGuard = new SocialFollowRateLimitGuard(
      limiter,
      config as unknown as ConfigService,
    );

    expect((defaultGuard as unknown as { points: number }).points).toBe(30);
  });
});
