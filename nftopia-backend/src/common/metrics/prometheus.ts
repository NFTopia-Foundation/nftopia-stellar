import { Injectable, Logger } from '@nestjs/common';
import {
  Registry,
  Counter,
  Histogram,
  Gauge,
  collectDefaultMetrics,
} from 'prom-client';

export const registry = new Registry();

collectDefaultMetrics({ register: registry });

const httpRequestsTotal = new Counter({
  name: 'http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'path', 'status_code'],
  registers: [registry],
});

const httpRequestDurationSeconds = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'path', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2, 5],
  registers: [registry],
});

const httpErrorsTotal = new Counter({
  name: 'http_errors_total',
  help: 'Total number of HTTP errors',
  labelNames: ['method', 'path', 'status_code'],
  registers: [registry],
});

const businessNftMintsTotal = new Counter({
  name: 'nft_mints_total',
  help: 'Total number of NFT mints',
  labelNames: ['collection_id'],
  registers: [registry],
});

const businessListingsCreatedTotal = new Counter({
  name: 'listings_created_total',
  help: 'Total number of listings created',
  labelNames: ['nft_id'],
  registers: [registry],
});

const businessSalesCompletedTotal = new Counter({
  name: 'sales_completed_total',
  help: 'Total number of sales completed',
  labelNames: ['seller_id'],
  registers: [registry],
});

const businessAuctionBidsTotal = new Counter({
  name: 'auction_bids_total',
  help: 'Total number of auction bids placed',
  labelNames: ['auction_id'],
  registers: [registry],
});

const businessTransactionsSettledTotal = new Counter({
  name: 'transactions_settled_total',
  help: 'Total number of transactions settled',
  labelNames: ['status'],
  registers: [registry],
});

const transactionReconciliationCorrectionsTotal = new Counter({
  name: 'transaction_reconciliation_corrections_total',
  help: 'Total number of transaction reconciliation corrections applied',
  labelNames: ['from_state', 'to_state'],
  registers: [registry],
});

export type AiModerationOutcome =
  | 'flagged'
  | 'below_threshold'
  | 'clean'
  | 'refused'
  | 'skipped'
  | 'error';

export type AiModerationQueueState =
  | 'waiting'
  | 'active'
  | 'delayed'
  | 'failed';

const aiModerationJobsProcessedTotal = new Counter({
  name: 'ai_moderation_jobs_processed_total',
  help: 'Total number of ai-moderation queue jobs processed, by outcome',
  labelNames: ['outcome'], // 'flagged' | 'below_threshold' | 'clean' | 'refused' | 'skipped' | 'error'
  registers: [registry],
});

const aiModerationJobsExhaustedTotal = new Counter({
  name: 'ai_moderation_jobs_exhausted_total',
  help: 'Total number of ai-moderation jobs that exhausted all retry attempts',
  registers: [registry],
});

const aiModerationQueueJobs = new Gauge({
  name: 'ai_moderation_queue_jobs',
  help: 'Current number of jobs in the ai-moderation queue by state',
  labelNames: ['state'], // 'waiting' | 'active' | 'delayed' | 'failed'
  registers: [registry],
});

const aiModerationJobDurationSeconds = new Histogram({
  name: 'ai_moderation_job_duration_seconds',
  help: 'End-to-end duration of ai-moderation job processing in seconds',
  labelNames: ['outcome'], // 'flagged' | 'below_threshold' | 'clean' | 'refused' | 'skipped' | 'error'
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60],
  registers: [registry],
});

const aiModerationAnthropicCallDurationSeconds = new Histogram({
  name: 'ai_moderation_anthropic_call_duration_seconds',
  help: 'Duration of Anthropic messages.create calls during ai-moderation in seconds',
  labelNames: ['outcome'], // 'success' | 'error'
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60],
  registers: [registry],
});

const aiModerationJobWaitSeconds = new Histogram({
  name: 'ai_moderation_job_wait_seconds',
  help: 'Time ai-moderation jobs spent waiting in the queue before processing, in seconds',
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300],
  registers: [registry],
});

const aiPlatformSpendUsd = new Gauge({
  name: 'ai_platform_spend_usd',
  help: 'Estimated aggregate AI spend in USD for the current reporting window',
  labelNames: ['window', 'tool_set'],
  registers: [registry],
});

const nftImageOptimizationBytes = new Histogram({
  name: 'nft_image_optimization_bytes',
  help: 'Original and optimized NFT image byte sizes',
  labelNames: ['format', 'stage'],
  buckets: [
    1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000,
    5_000_000, 10_000_000,
  ],
  registers: [registry],
});

const nftImageOptimizationFallbacksTotal = new Counter({
  name: 'nft_image_optimization_fallbacks_total',
  help: 'Total NFT image optimization requests that fell back to originals',
  labelNames: ['format'],
  registers: [registry],
});

const authLoginFailuresTotal = new Counter({
  name: 'auth_login_failures_total',
  help: 'Failed email/password login attempts',
  registers: [registry],
});

const authLoginLockoutsTotal = new Counter({
  name: 'auth_login_lockouts_total',
  help: 'Login lockouts applied after repeated failures, by scope (account or ip)',
  labelNames: ['scope'],
  registers: [registry],
});

const authLoginLockedRejectionsTotal = new Counter({
  name: 'auth_login_locked_rejections_total',
  help: 'Login attempts rejected because the account or source IP was locked',
  registers: [registry],
});

const authLoginLockoutStoreErrorsTotal = new Counter({
  name: 'auth_login_lockout_store_errors_total',
  help: 'Lockout store (Redis) failures; login is allowed when this happens',
  labelNames: ['operation'],
  registers: [registry],
});

const contractIndexerLatestLedger = new Gauge({
  name: 'contract_indexer_latest_ledger',
  help: 'Latest ledger observed by an indexer pipeline on its last run',
  labelNames: ['pipeline'], // 'contract_event' | 'horizon_ingest'
  registers: [registry],
});

const contractIndexerCursorLedger = new Gauge({
  name: 'contract_indexer_cursor_ledger',
  help: 'Last ledger an indexer pipeline has fully processed',
  labelNames: ['pipeline'],
  registers: [registry],
});

const contractIndexerLagLedgers = new Gauge({
  name: 'contract_indexer_lag_ledgers',
  help: 'Ledgers between the latest observed ledger and the indexer cursor (#811)',
  labelNames: ['pipeline'],
  registers: [registry],
});

const contractIndexerRunsTotal = new Counter({
  name: 'contract_indexer_runs_total',
  help: 'Total indexer pipeline runs, by outcome',
  labelNames: ['pipeline', 'outcome'], // 'success' | 'fetch_error' | 'process_error'
  registers: [registry],
});

const sorobanRpcCircuitState = new Gauge({
  name: 'soroban_rpc_circuit_state',
  help: 'Soroban RPC circuit breaker state: 0=closed, 1=half_open, 2=open (#812)',
  registers: [registry],
});

const transactionRetryQueueSize = new Gauge({
  name: 'transaction_retry_queue_size',
  help: 'Current number of pending and processing transaction retries (#743)',
  registers: [registry],
});

const transactionRetryDlqSize = new Gauge({
  name: 'transaction_retry_dlq_size',
  help: 'Current number of transaction retries in the dead-letter queue (DLQ) (#743)',
  registers: [registry],
});

@Injectable()
export class PrometheusService {
  private readonly logger = new Logger(PrometheusService.name);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  startRequestTimer(_method?: string, _route?: string): () => number {
    const start = Date.now();
    return () => (Date.now() - start) / 1000;
  }

  observeHttpRequestDuration(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    try {
      httpRequestDurationSeconds.observe(
        { method, path: route, status_code: String(statusCode) },
        durationSeconds,
      );
    } catch (error) {
      this.logger.warn(`Failed to observe request duration: ${error}`);
    }
  }

  incrementHttpRequestsTotal(
    method: string,
    route: string,
    statusCode: number,
  ): void {
    try {
      httpRequestsTotal.inc({
        method,
        path: route,
        status_code: String(statusCode),
      });
    } catch (error) {
      this.logger.warn(`Failed to increment http_requests_total: ${error}`);
    }
  }

  incrementHttpErrorsTotal(
    method: string,
    route: string,
    statusCode: number,
  ): void {
    try {
      httpErrorsTotal.inc({
        method,
        path: route,
        status_code: String(statusCode),
      });
    } catch (error) {
      this.logger.warn(`Failed to increment http_errors_total: ${error}`);
    }
  }

  incrementNftMint(collectionId?: string): void {
    try {
      businessNftMintsTotal.inc({ collection_id: collectionId ?? 'unknown' });
    } catch (error) {
      this.logger.warn(`Failed to increment nft_mints_total: ${error}`);
    }
  }

  incrementListingCreated(nftId: string): void {
    try {
      businessListingsCreatedTotal.inc({ nft_id: nftId });
    } catch (error) {
      this.logger.warn(`Failed to increment listings_created_total: ${error}`);
    }
  }

  incrementSaleCompleted(sellerId: string): void {
    try {
      businessSalesCompletedTotal.inc({ seller_id: sellerId });
    } catch (error) {
      this.logger.warn(`Failed to increment sales_completed_total: ${error}`);
    }
  }

  incrementAuctionBid(auctionId: string): void {
    try {
      businessAuctionBidsTotal.inc({ auction_id: auctionId });
    } catch (error) {
      this.logger.warn(`Failed to increment auction_bids_total: ${error}`);
    }
  }

  incrementTransactionSettled(status: string): void {
    try {
      businessTransactionsSettledTotal.inc({ status });
    } catch (error) {
      this.logger.warn(
        `Failed to increment transactions_settled_total: ${error}`,
      );
    }
  }

  incrementTransactionReconciliationCorrection(
    fromState: string,
    toState: string,
  ): void {
    try {
      transactionReconciliationCorrectionsTotal.inc({
        from_state: fromState,
        to_state: toState,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to increment transaction_reconciliation_corrections_total: ${error}`,
      );
    }
  }

  incrementAiModerationJobProcessed(outcome: AiModerationOutcome): void {
    try {
      aiModerationJobsProcessedTotal.inc({ outcome });
    } catch (error) {
      this.logger.warn(
        `Failed to increment ai_moderation_jobs_processed_total: ${error}`,
      );
    }
  }

  incrementAiModerationJobsExhausted(): void {
    try {
      aiModerationJobsExhaustedTotal.inc();
    } catch (error) {
      this.logger.warn(
        `Failed to increment ai_moderation_jobs_exhausted_total: ${error}`,
      );
    }
  }

  setAiModerationQueueJobs(
    counts: Partial<Record<AiModerationQueueState, number>>,
  ): void {
    try {
      const states: AiModerationQueueState[] = [
        'waiting',
        'active',
        'delayed',
        'failed',
      ];
      for (const state of states) {
        const value = counts[state];
        if (typeof value === 'number' && Number.isFinite(value)) {
          aiModerationQueueJobs.set({ state }, value);
        }
      }
    } catch (error) {
      this.logger.warn(`Failed to set ai_moderation_queue_jobs: ${error}`);
    }
  }

  observeAiModerationJobDuration(
    outcome: AiModerationOutcome,
    durationSeconds: number,
  ): void {
    try {
      aiModerationJobDurationSeconds.observe({ outcome }, durationSeconds);
    } catch (error) {
      this.logger.warn(
        `Failed to observe ai_moderation_job_duration_seconds: ${error}`,
      );
    }
  }

  observeAiModerationAnthropicCallDuration(
    outcome: 'success' | 'error',
    durationSeconds: number,
  ): void {
    try {
      aiModerationAnthropicCallDurationSeconds.observe(
        { outcome },
        durationSeconds,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to observe ai_moderation_anthropic_call_duration_seconds: ${error}`,
      );
    }
  }

  observeAiModerationJobWait(durationSeconds: number): void {
    try {
      aiModerationJobWaitSeconds.observe(Math.max(0, durationSeconds));
    } catch (error) {
      this.logger.warn(
        `Failed to observe ai_moderation_job_wait_seconds: ${error}`,
      );
    }
  }

  setAiPlatformSpendUsd(
    window: 'daily' | 'monthly',
    toolSet: string,
    value: number,
  ): void {
    try {
      aiPlatformSpendUsd.set({ window, tool_set: toolSet }, value);
    } catch (error) {
      this.logger.warn(`Failed to set ai_platform_spend_usd: ${error}`);
    }
  }

  observeNftImageOptimization(
    format: string,
    originalBytes: number,
    optimizedBytes: number,
  ): void {
    try {
      nftImageOptimizationBytes.observe(
        { format, stage: 'original' },
        originalBytes,
      );
      nftImageOptimizationBytes.observe(
        { format, stage: 'optimized' },
        optimizedBytes,
      );
    } catch (error) {
      this.logger.warn(`Failed to observe NFT image optimization: ${error}`);
    }
  }

  incrementNftImageOptimizationFallback(format: string): void {
    try {
      nftImageOptimizationFallbacksTotal.inc({ format });
    } catch (error) {
      this.logger.warn(
        `Failed to increment nft_image_optimization_fallbacks_total: ${error}`,
      );
    }
  }

  incrementLoginFailure(): void {
    try {
      authLoginFailuresTotal.inc();
    } catch (error) {
      this.logger.warn(
        `Failed to increment auth_login_failures_total: ${error}`,
      );
    }
  }

  incrementLoginLockout(scope: 'account' | 'ip'): void {
    try {
      authLoginLockoutsTotal.inc({ scope });
    } catch (error) {
      this.logger.warn(
        `Failed to increment auth_login_lockouts_total: ${error}`,
      );
    }
  }

  incrementLoginLockedRejection(): void {
    try {
      authLoginLockedRejectionsTotal.inc();
    } catch (error) {
      this.logger.warn(
        `Failed to increment auth_login_locked_rejections_total: ${error}`,
      );
    }
  }

  incrementLoginLockoutStoreError(operation: string): void {
    try {
      authLoginLockoutStoreErrorsTotal.inc({ operation });
    } catch (error) {
      this.logger.warn(
        `Failed to increment auth_login_lockout_store_errors_total: ${error}`,
      );
    }
  }

  setIndexerLedgers(
    pipeline: string,
    latestLedger: number,
    cursorLedger: number,
  ): void {
    try {
      contractIndexerLatestLedger.set({ pipeline }, latestLedger);
      contractIndexerCursorLedger.set({ pipeline }, cursorLedger);
      contractIndexerLagLedgers.set(
        { pipeline },
        Math.max(0, latestLedger - cursorLedger),
      );
    } catch (error) {
      this.logger.warn(`Failed to set contract indexer lag metrics: ${error}`);
    }
  }

  incrementIndexerRun(
    pipeline: string,
    outcome: 'success' | 'fetch_error' | 'process_error',
  ): void {
    try {
      contractIndexerRunsTotal.inc({ pipeline, outcome });
    } catch (error) {
      this.logger.warn(
        `Failed to increment contract_indexer_runs_total: ${error}`,
      );
    }
  }

  setSorobanCircuitState(state: 'closed' | 'half_open' | 'open'): void {
    try {
      const value = { closed: 0, half_open: 1, open: 2 }[state];
      sorobanRpcCircuitState.set(value);
    } catch (error) {
      this.logger.warn(`Failed to set soroban_rpc_circuit_state: ${error}`);
    }
  }

  setTransactionRetryQueueMetrics(queueSize: number, dlqSize: number): void {
    try {
      transactionRetryQueueSize.set(queueSize);
      transactionRetryDlqSize.set(dlqSize);
    } catch (error) {
      this.logger.warn(
        `Failed to set transaction_retry_queue_size/dlq_size: ${error}`,
      );
    }
  }

  async getMetrics(): Promise<string> {
    return registry.metrics();
  }

  getRegistry(): Registry {
    return registry;
  }
}

export const prometheus = new PrometheusService();
