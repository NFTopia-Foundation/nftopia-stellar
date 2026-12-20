import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type {
  RateLimitConsumeResult,
  RateLimiterClient,
} from './rate-limiter-client.interface';

export const SOCIAL_FOLLOW_RATE_LIMITER = 'SOCIAL_FOLLOW_RATE_LIMITER';

type RequestWithUser = Request & { user?: { userId?: string } };

/**
 * Per-user rate limiter for POST/DELETE /social/users/:id/follow (#810).
 * Deliberately separate from the global RedisRateGuard: the global bucket
 * (100 req/min, keyed by IP) is far too loose to stop spam-following or
 * follow/unfollow notification churn from one account, so this gives the
 * route its own, user-keyed budget — same reasoning and pattern as
 * CopilotRateLimitGuard.
 *
 * Configured via SOCIAL_FOLLOW_RATE_LIMIT_POINTS / SOCIAL_FOLLOW_RATE_LIMIT_TTL
 * (default 30 actions per 600s). Must run after JwtAuthGuard so
 * req.user.userId is populated; falls back to IP keying (via req.ip, not
 * the spoofable X-Forwarded-For header — see redis-rate.guard.ts) only if a
 * user id is unexpectedly missing.
 */
@Injectable()
export class SocialFollowRateLimitGuard implements CanActivate {
  private readonly points: number;

  constructor(
    @Inject(SOCIAL_FOLLOW_RATE_LIMITER)
    private readonly limiter: RateLimiterClient,
    private readonly config: ConfigService,
  ) {
    this.points = Number(
      this.config.get('SOCIAL_FOLLOW_RATE_LIMIT_POINTS') ?? 30,
    );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithUser>();
    const res = context.switchToHttp().getResponse<Response>();

    const key = this.resolveKey(req);

    try {
      const result = await this.limiter.consume(key, 1);
      res.setHeader('X-RateLimit-Limit', String(this.points));
      res.setHeader(
        'X-RateLimit-Remaining',
        String(Math.max(0, result.remainingPoints ?? 0)),
      );
      return true;
    } catch (error: unknown) {
      const rejRes = error as RateLimitConsumeResult;
      const retrySecs = Math.ceil((rejRes.msBeforeNext ?? 0) / 1000) || 1;
      res.setHeader('Retry-After', String(retrySecs));
      res.setHeader('X-RateLimit-Limit', String(this.points));
      res.setHeader('X-RateLimit-Remaining', '0');
      throw new HttpException(
        'Too many follow/unfollow requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private resolveKey(req: RequestWithUser): string {
    const userId = req.user?.userId;
    if (userId) {
      return `user:${userId}`;
    }

    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    return `ip:${ip}`;
  }
}
