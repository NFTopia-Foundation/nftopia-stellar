# Transaction-retry DLQ metrics and alerting (#743)

Failed on-chain settlements that exhaust their retry attempts enter the `transaction_retries` dead-letter queue (`status = 'dlq'`). Because those entries represent stuck user purchases or payouts, silent DLQ growth needs to be observable both in Prometheus and via operator notifications.

## Metrics

`TransactionDlqAlertService` (`src/modules/transaction/transaction-dlq-alert.service.ts`) polls `TransactionRetryQueueService.getPrometheusMetrics()` every minute and updates two gauges in `src/common/metrics/prometheus.ts`:

- `transaction_retry_queue_size` — current number of `pending` + `processing` transaction retries.
- `transaction_retry_dlq_size` — current number of transaction retries in `dlq` status.

## Alerting

On each scheduled check, if `dlqSize > TRANSACTION_DLQ_ALERT_THRESHOLD` (default `10`):

- **Always** logs at `error` level with the current `dlqSize`, `threshold`, and `queueSize`.
- **Optionally** emails `TRANSACTION_DLQ_ALERT_EMAIL`, debounced by `TRANSACTION_DLQ_ALERT_DEBOUNCE_MS` (default `900000` ms / 15 minutes). Checks suppressed during the debounce window are counted and reported in the next email.

See `.env.example` for the configuration keys.

## Example Prometheus alert rule

```yaml
groups:
  - name: nftopia-transaction-retry
    rules:
      - alert: TransactionRetryDlqHigh
        expr: transaction_retry_dlq_size > 10
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: 'NFTopia transaction-retry DLQ has {{ $value }} entries'
          description: 'transaction_retry_dlq_size has exceeded 10 for 5 minutes. Inspect /transaction-retry/dlq in the admin console and check Soroban RPC / settlement health.'
```

Tune the `10` threshold and `for: 5m` duration to match your deployment's expected settlement volume and `TRANSACTION_DLQ_ALERT_THRESHOLD`.
