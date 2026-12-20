import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/** One cached outcome for a given Idempotency-Key (#809). */
export interface IdempotencyRecord {
  userId: string;
  route: string;
  requestHash: string;
  status: number;
  body: unknown;
}

/**
 * Redis-backed store for IdempotencyInterceptor (#809): key -> the
 * (user id, route, request hash, response status/body) of the first
 * request made with that Idempotency-Key, so a retried request with the
 * same key can be answered from the stored record instead of re-running
 * the handler.
 */
@Injectable()
export class IdempotencyStoreService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(private readonly config: ConfigService) {
    this.redis = new Redis({
      host: this.config.get<string>('REDIS_HOST') ?? 'localhost',
      port: Number(this.config.get('REDIS_PORT') ?? 6379),
      password: this.config.get<string>('REDIS_PASSWORD') ?? undefined,
    });
  }

  async get(key: string): Promise<IdempotencyRecord | null> {
    const raw = await this.redis.get(this.prefixed(key));
    if (!raw) return null;
    return JSON.parse(raw) as IdempotencyRecord;
  }

  async set(
    key: string,
    record: IdempotencyRecord,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.set(
      this.prefixed(key),
      JSON.stringify(record),
      'EX',
      ttlSeconds,
    );
  }

  private prefixed(key: string): string {
    return `idempotency:${key}`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}
