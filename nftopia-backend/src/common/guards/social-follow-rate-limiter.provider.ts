import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RateLimiterRedis } from 'rate-limiter-flexible';
import Redis from 'ioredis';
import { SOCIAL_FOLLOW_RATE_LIMITER } from './social-follow-rate-limit.guard';

/**
 * Builds the Redis-backed RateLimiterClient used by
 * SocialFollowRateLimitGuard. Kept as a separate factory provider (rather
 * than constructed inline in the guard) so the guard itself can be unit
 * tested with a fake limiter — same reasoning as copilotRateLimiterProvider,
 * which this otherwise mirrors with its own key prefix and defaults.
 */
export const socialFollowRateLimiterProvider: Provider = {
  provide: SOCIAL_FOLLOW_RATE_LIMITER,
  inject: [ConfigService],
  useFactory: (config: ConfigService) => {
    const points = Number(config.get('SOCIAL_FOLLOW_RATE_LIMIT_POINTS') ?? 30);
    const duration = Number(config.get('SOCIAL_FOLLOW_RATE_LIMIT_TTL') ?? 600);

    const client = new Redis({
      host: config.get<string>('REDIS_HOST') ?? 'localhost',
      port: Number(config.get('REDIS_PORT') ?? 6379),
      password: config.get<string>('REDIS_PASSWORD') ?? undefined,
    });

    return new RateLimiterRedis({
      storeClient: client,
      points,
      duration,
      keyPrefix: 'social-follow-rl',
    });
  },
};
