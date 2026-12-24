import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrometheusService } from '../../common/metrics/prometheus';
import { EmailService } from '../email/email.service';
import { TransactionRetryQueueService } from './transaction-retry-queue.service';

const DEFAULT_DLQ_ALERT_THRESHOLD = 10;
const DEFAULT_DEBOUNCE_MS = 15 * 60 * 1000;

/**
 * Periodically exports transaction-retry queue and DLQ sizes to Prometheus
 * gauges and emits a debounced operator alert when the DLQ exceeds
 * `TRANSACTION_DLQ_ALERT_THRESHOLD` (#743).
 *
 * Time Complexity: O(1) per scheduled check (6 parallel indexed count queries)
 * Space Complexity: O(1) scalar state (lastSentAt, suppressed)
 */
@Injectable()
export class TransactionDlqAlertService {
  private readonly logger = new Logger(TransactionDlqAlertService.name);
  private lastSentAt = 0;
  private suppressed = 0;

  constructor(
    private readonly retryQueueService: TransactionRetryQueueService,
    private readonly prometheus: PrometheusService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
  ) {}

  resolveThreshold(): number {
    const raw = this.configService.get<string | number>(
      'TRANSACTION_DLQ_ALERT_THRESHOLD',
    );
    if (raw === undefined || raw === null || raw === '') {
      return DEFAULT_DLQ_ALERT_THRESHOLD;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 && Number.isInteger(parsed)
      ? parsed
      : DEFAULT_DLQ_ALERT_THRESHOLD;
  }

  private resolveDebounceMs(): number {
    const raw = this.configService.get<string | number>(
      'TRANSACTION_DLQ_ALERT_DEBOUNCE_MS',
    );
    if (raw === undefined || raw === null || raw === '') {
      return DEFAULT_DEBOUNCE_MS;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0
      ? parsed
      : DEFAULT_DEBOUNCE_MS;
  }

  /**
   * Refreshes `transaction_retry_queue_size` and `transaction_retry_dlq_size`
   * gauges and checks the DLQ alert threshold. Never throws so a transient
   * metrics or email error cannot crash the scheduler.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async checkAndAlert(): Promise<void> {
    try {
      const { queueSize, dlqSize } =
        await this.retryQueueService.getPrometheusMetrics();

      this.prometheus.setTransactionRetryQueueMetrics(queueSize, dlqSize);

      const threshold = this.resolveThreshold();
      if (dlqSize <= threshold) {
        return;
      }

      this.logger.error(
        `Transaction-retry DLQ size (${dlqSize}) exceeds threshold (${threshold}); active queue size=${queueSize}`,
      );

      const to = this.configService.get<string>('TRANSACTION_DLQ_ALERT_EMAIL');
      if (!to) {
        return;
      }

      const debounceMs = this.resolveDebounceMs();
      const now = Date.now();
      if (this.lastSentAt !== 0 && now - this.lastSentAt < debounceMs) {
        this.suppressed += 1;
        return;
      }

      const suppressedCount = this.suppressed;
      this.lastSentAt = now;
      this.suppressed = 0;

      await this.emailService.sendTransactionDlqAlertEmail(
        to,
        dlqSize,
        queueSize,
        threshold,
        suppressedCount,
      );
    } catch (err) {
      this.logger.error(
        `Failed to update transaction-retry DLQ metrics/alert: ${(err as Error).message}`,
      );
    }
  }
}
