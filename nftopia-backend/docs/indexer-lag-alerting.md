# Contract-event / Horizon indexer lag metrics and alerting (#811)

Two background pipelines keep off-chain data in sync with the Stellar chain: `ContractEventIndexerJob` (Soroban contract events, via `MarketplaceSettlementClient`) and `IndexerService` (Horizon transaction history). Both can silently fall behind — an RPC/Horizon outage, a crashed process, or a bug that throws on every run — with no visible symptom beyond stale data. This documents the metrics and alert that make that lag observable.

## Metrics

Both pipelines report through the same Prometheus gauges/counter in `src/common/metrics/prometheus.ts`, distinguished by a `pipeline` label (`contract_event` or `horizon_ingest`):

- `contract_indexer_latest_ledger{pipeline}` — the latest ledger the pipeline observed on its last successful check (from the Soroban RPC's `getEventsSince` result, or Horizon's `GET /ledgers?order=desc&limit=1`).
- `contract_indexer_cursor_ledger{pipeline}` — the last ledger the pipeline has fully processed and persisted.
- `contract_indexer_lag_ledgers{pipeline}` — `latest - cursor`, clamped to 0.
- `contract_indexer_runs_total{pipeline,outcome}` — a counter per run, `outcome` one of `success`, `fetch_error`, `process_error`.

Lag is only recomputed on a **successful** run for `ContractEventIndexerJob` (a failed fetch gives no new "latest ledger" to compare against, so the gauges are left at their last known values rather than misreported). `IndexerService` updates the gauges whenever it can still reach Horizon's `/ledgers` endpoint, even if a per-contract transaction fetch failed.

## Alerting

`IndexerLagAlertService` (`src/jobs/indexer-lag-alert.service.ts`) is called by both pipelines after every successful lag computation:

- **Always** logs at `error` level when `lagLedgers` exceeds `INDEXER_LAG_ALERT_LEDGERS` (default 50) — this is the floor signal and needs no configuration.
- **Optionally** emails `INDEXER_ALERT_EMAIL`, debounced per pipeline by `INDEXER_LAG_ALERT_DEBOUNCE_MS` (default 15 minutes) so a sustained outage sends one email per window, reporting how many checks were suppressed in between, rather than flooding the inbox.

See `.env.example` for the three config keys.

## Example Prometheus alert rule

```yaml
groups:
  - name: nftopia-indexer
    rules:
      - alert: IndexerLagHigh
        expr: contract_indexer_lag_ledgers > 50
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: 'NFTopia indexer pipeline "{{ $labels.pipeline }}" is {{ $value }} ledgers behind'
          description: 'contract_indexer_lag_ledgers has exceeded 50 for pipeline={{ $labels.pipeline }} for 5 minutes. Check Soroban RPC / Horizon reachability and recent contract_indexer_runs_total{outcome!="success"} counts.'

      - alert: IndexerRunsFailing
        expr: increase(contract_indexer_runs_total{outcome!="success"}[10m]) > 5
        labels:
          severity: warning
        annotations:
          summary: 'NFTopia indexer pipeline "{{ $labels.pipeline }}" has failed runs'
          description: '{{ $value }} non-success runs (outcome={{ $labels.outcome }}) for pipeline={{ $labels.pipeline }} in the last 10 minutes.'
```

Tune the `50`-ledger threshold and the `for: 5m` window to match the deployment's ledger close time and acceptable staleness.
