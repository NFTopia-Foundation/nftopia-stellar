import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash } from 'crypto';
import { Observable, firstValueFrom, of } from 'rxjs';
import { DistributedLockService } from '../locks/distributed-lock.service';
import { IdempotencyStoreService } from './idempotency-store.service';

const RECORD_TTL_SECONDS = 24 * 60 * 60;
const LOCK_TTL_MS = 30_000;

type RequestWithUser = Request & { user?: { userId?: string } };

/**
 * Reusable interceptor adding Idempotency-Key support to a write endpoint
 * (#809). Opt in per-route with `@UseInterceptors(IdempotencyInterceptor)`
 * (the owning module must provide IdempotencyStoreService and
 * DistributedLockService).
 *
 * With no Idempotency-Key header, the request runs normally — idempotency
 * is opt-in per request, not forced on every caller.
 *
 * With a key:
 * 1. A prior request with the same (caller, route, key) and an identical
 *    body replays its stored response instead of re-running the handler.
 * 2. The same key with a *different* body returns 422 — a key must mean
 *    the same logical request every time.
 * 3. A second request with the same key while the first is still being
 *    processed returns 409 (a short Redis lock, not the 24h record TTL).
 *
 * Keyed by (authenticated user id, or caller IP if unauthenticated) plus
 * the exact request URL (so e.g. POST /orders/A/execute and
 * POST /orders/B/execute with the same header never collide) — see
 * resolveScope().
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly store: IdempotencyStoreService,
    private readonly lock: DistributedLockService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<RequestWithUser>();
    const idempotencyKey = req.headers['idempotency-key'] as string | undefined;
    if (!idempotencyKey) {
      return next.handle();
    }

    const recordKey = `${this.resolveScope(req)}:${idempotencyKey}`;
    const requestHash = this.hashRequest(req.body);

    const existing = await this.store.get(recordKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new UnprocessableEntityException(
          'This Idempotency-Key was already used with a different request.',
        );
      }
      this.logger.log(
        `Replaying stored response for Idempotency-Key ${idempotencyKey}`,
      );
      if (existing.status >= 400) {
        throw new HttpException(
          existing.body as string | Record<string, unknown>,
          existing.status,
        );
      }
      return of(existing.body);
    }

    const lockKey = `idempotency-lock:${recordKey}`;
    const lockToken = await this.lock.acquire(lockKey, LOCK_TTL_MS);
    if (!lockToken) {
      throw new ConflictException(
        'A request with this Idempotency-Key is already being processed.',
      );
    }

    try {
      const body: unknown = await firstValueFrom(next.handle());
      const status = this.currentStatusCode(context, 200);
      await this.store.set(
        recordKey,
        {
          userId: this.resolveScope(req),
          route: recordKey,
          requestHash,
          status,
          body,
        },
        RECORD_TTL_SECONDS,
      );
      return of(body);
    } catch (error: unknown) {
      if (error instanceof HttpException) {
        await this.store.set(
          recordKey,
          {
            userId: this.resolveScope(req),
            route: recordKey,
            requestHash,
            status: error.getStatus(),
            body: error.getResponse(),
          },
          RECORD_TTL_SECONDS,
        );
      }
      throw error;
    } finally {
      await this.lock.release(lockKey, lockToken);
    }
  }

  /**
   * The status Nest will actually send for a successful response on this
   * route (its @HttpCode() override, or the method-based default — 201
   * for POST). Mirrors Nest's own resolution so a replayed success is
   * stored under the same status a fresh success would carry.
   */
  private currentStatusCode(
    context: ExecutionContext,
    fallback: number,
  ): number {
    const res = context.switchToHttp().getResponse<{ statusCode?: number }>();
    return res.statusCode ?? fallback;
  }

  private resolveScope(req: RequestWithUser): string {
    const caller = req.user?.userId ?? `ip:${req.ip ?? 'unknown'}`;
    return `${caller}:${req.method}:${req.originalUrl ?? req.url}`;
  }

  private hashRequest(body: unknown): string {
    return createHash('sha256')
      .update(JSON.stringify(body ?? {}))
      .digest('hex');
  }
}
