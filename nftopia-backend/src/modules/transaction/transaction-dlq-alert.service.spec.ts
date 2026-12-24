import type { ConfigService } from '@nestjs/config';
import { PrometheusService } from '../../common/metrics/prometheus';
import type { EmailService } from '../email/email.service';
import type { TransactionRetryQueueService } from './transaction-retry-queue.service';
import { TransactionDlqAlertService } from './transaction-dlq-alert.service';

describe('TransactionDlqAlertService (#743)', () => {
  const retryQueueService = { getPrometheusMetrics: jest.fn() };
  const prometheus = { setTransactionRetryQueueMetrics: jest.fn() };
  const emailService = { sendTransactionDlqAlertEmail: jest.fn() };
  let env: Record<string, string | undefined>;
  let service: TransactionDlqAlertService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-22T00:00:00Z'));
    env = {
      TRANSACTION_DLQ_ALERT_THRESHOLD: '10',
      TRANSACTION_DLQ_ALERT_EMAIL: 'ops@nftopia.test',
      TRANSACTION_DLQ_ALERT_DEBOUNCE_MS: '60000',
    };
    retryQueueService.getPrometheusMetrics.mockResolvedValue({
      queueSize: 4,
      dlqSize: 2,
      retryRate: 0.9,
      successRate: 1,
    });
    emailService.sendTransactionDlqAlertEmail.mockResolvedValue(undefined);
    service = new TransactionDlqAlertService(
      retryQueueService as unknown as TransactionRetryQueueService,
      prometheus as unknown as PrometheusService,
      { get: (k: string) => env[k] } as unknown as ConfigService,
      emailService as unknown as EmailService,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('updates queue and DLQ Prometheus gauges on each run', async () => {
    await service.checkAndAlert();

    expect(prometheus.setTransactionRetryQueueMetrics).toHaveBeenCalledWith(
      4,
      2,
    );
    expect(emailService.sendTransactionDlqAlertEmail).not.toHaveBeenCalled();
  });

  it('does not alert when DLQ size is at or below threshold', async () => {
    retryQueueService.getPrometheusMetrics.mockResolvedValue({
      queueSize: 5,
      dlqSize: 10,
      retryRate: 0.5,
      successRate: 1,
    });

    await service.checkAndAlert();

    expect(prometheus.setTransactionRetryQueueMetrics).toHaveBeenCalledWith(
      5,
      10,
    );
    expect(emailService.sendTransactionDlqAlertEmail).not.toHaveBeenCalled();
  });

  it('sends an operator email immediately when DLQ size exceeds threshold', async () => {
    retryQueueService.getPrometheusMetrics.mockResolvedValue({
      queueSize: 7,
      dlqSize: 11,
      retryRate: 0.5,
      successRate: 1,
    });

    await service.checkAndAlert();

    expect(emailService.sendTransactionDlqAlertEmail).toHaveBeenCalledWith(
      'ops@nftopia.test',
      11,
      7,
      10,
      0,
    );
  });

  it('debounces alerts inside the window and reports suppressed count on the next alert', async () => {
    retryQueueService.getPrometheusMetrics.mockResolvedValue({
      queueSize: 3,
      dlqSize: 12,
      retryRate: 0.5,
      successRate: 1,
    });

    await service.checkAndAlert();
    await service.checkAndAlert();
    await service.checkAndAlert();
    expect(emailService.sendTransactionDlqAlertEmail).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + 61_000);
    await service.checkAndAlert();
    expect(emailService.sendTransactionDlqAlertEmail).toHaveBeenCalledTimes(2);
    expect(emailService.sendTransactionDlqAlertEmail).toHaveBeenLastCalledWith(
      'ops@nftopia.test',
      12,
      3,
      10,
      2,
    );
  });

  it('supports threshold of 0 when explicitly configured', () => {
    env.TRANSACTION_DLQ_ALERT_THRESHOLD = '0';
    expect(service.resolveThreshold()).toBe(0);
  });

  it('defaults threshold to 10 when unconfigured or invalid', () => {
    env.TRANSACTION_DLQ_ALERT_THRESHOLD = undefined;
    expect(service.resolveThreshold()).toBe(10);

    env.TRANSACTION_DLQ_ALERT_THRESHOLD = '-3';
    expect(service.resolveThreshold()).toBe(10);
  });

  it('does not send email when TRANSACTION_DLQ_ALERT_EMAIL is unset', async () => {
    env.TRANSACTION_DLQ_ALERT_EMAIL = undefined;
    retryQueueService.getPrometheusMetrics.mockResolvedValue({
      queueSize: 2,
      dlqSize: 15,
      retryRate: 0.5,
      successRate: 1,
    });

    await service.checkAndAlert();

    expect(prometheus.setTransactionRetryQueueMetrics).toHaveBeenCalledWith(
      2,
      15,
    );
    expect(emailService.sendTransactionDlqAlertEmail).not.toHaveBeenCalled();
  });

  it('never throws when metrics fetch or email send fails', async () => {
    retryQueueService.getPrometheusMetrics.mockRejectedValueOnce(
      new Error('db down'),
    );
    await expect(service.checkAndAlert()).resolves.toBeUndefined();

    retryQueueService.getPrometheusMetrics.mockResolvedValueOnce({
      queueSize: 1,
      dlqSize: 20,
      retryRate: 0.5,
      successRate: 1,
    });
    emailService.sendTransactionDlqAlertEmail.mockRejectedValueOnce(
      new Error('smtp error'),
    );
    await expect(service.checkAndAlert()).resolves.toBeUndefined();
  });
});

describe('PrometheusService transaction-retry gauges (#743)', () => {
  it('exports transaction_retry_queue_size and transaction_retry_dlq_size in Prometheus output', async () => {
    const prom = new PrometheusService();
    prom.setTransactionRetryQueueMetrics(7, 3);

    const output = await prom.getMetrics();
    expect(output).toContain('transaction_retry_queue_size 7');
    expect(output).toContain('transaction_retry_dlq_size 3');
  });
});
