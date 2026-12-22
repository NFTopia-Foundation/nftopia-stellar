import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailService } from '../modules/email/email.service';

const DEFAULT_LAG_ALERT_LEDGERS = 50;
const DEFAULT_DEBOUNCE_MS = 15 * 60 * 1000;

/**
 * Operator alert for sustained contract-event / Horizon indexer lag (#811).
 * Debounced per pipeline (per process): logs at error level on every run
 * that exceeds the threshold, but sends at most one email per pipeline per
 * debounce window, reporting how many were suppressed in between — a burst
 * of slow runs (e.g. an RPC provider outage) shouldn't flood the inbox.
 */
@Injectable()
export class IndexerLagAlertService {
  private readonly logger = new Logger(IndexerLagAlertService.name);
  private readonly lastSentAt = new Map<string, number>();
  private readonly suppressed = new Map<string, number>();

  constructor(
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  resolveThreshold(): number {
    const raw = Number(
      this.configService.get<string>('INDEXER_LAG_ALERT_LEDGERS'),
    );
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_LAG_ALERT_LEDGERS;
  }

  /** Never throws — an alert failure must not mask the indexing run. */
  async checkLag(pipeline: string, lagLedgers: number): Promise<void> {
    try {
      const threshold = this.resolveThreshold();
      if (lagLedgers <= threshold) return;

      this.logger.error(
        `Indexer pipeline "${pipeline}" is ${lagLedgers} ledgers behind (threshold ${threshold})`,
      );

      const to = this.configService.get<string>('INDEXER_ALERT_EMAIL');
      if (!to) return;

      const debounceMs = this.resolveDebounceMs();
      const now = Date.now();
      const lastSentAt = this.lastSentAt.get(pipeline) ?? 0;
      if (lastSentAt !== 0 && now - lastSentAt < debounceMs) {
        this.suppressed.set(pipeline, (this.suppressed.get(pipeline) ?? 0) + 1);
        return;
      }

      const suppressedCount = this.suppressed.get(pipeline) ?? 0;
      this.lastSentAt.set(pipeline, now);
      this.suppressed.set(pipeline, 0);
      await this.emailService.sendIndexerLagAlertEmail(
        to,
        pipeline,
        lagLedgers,
        threshold,
        suppressedCount,
      );
    } catch (err) {
      this.logger.error(
        `Failed to send indexer lag alert for pipeline=${pipeline}: ${(err as Error).message}`,
      );
    }
  }

  private resolveDebounceMs(): number {
    const raw = Number(
      this.configService.get<string>('INDEXER_LAG_ALERT_DEBOUNCE_MS'),
    );
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_DEBOUNCE_MS;
  }
}
