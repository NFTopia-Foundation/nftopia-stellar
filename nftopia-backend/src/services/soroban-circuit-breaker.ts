import { ServiceUnavailableException } from '@nestjs/common';

export type CircuitState = 'closed' | 'open' | 'half_open';

export type SorobanCircuitBreakerOptions = {
  /** Failures within `windowMs` needed to trip the breaker open. */
  failureThreshold: number;
  /** Sliding window, in ms, that failures are counted over. */
  windowMs: number;
  /** How long the breaker stays open before allowing a half-open probe. */
  cooldownMs: number;
  /** Called whenever the breaker transitions to a new state (for logging/metrics). */
  onStateChange?: (state: CircuitState) => void;
};

/**
 * Circuit breaker around Soroban RPC / Horizon calls (#812). One instance
 * guards all calls made through a single SorobanRpcService — closed lets
 * calls through and counts failures in a sliding window; N failures in
 * that window trips it open, where every call fails fast without being
 * attempted; after a cooldown it allows exactly one half-open probe
 * through, closing on success and reopening on failure.
 *
 * Deterministic errors (bad input, contract rejections, 4xx) are excluded
 * from tripping the breaker by the caller — see `recordOutcome`'s
 * `countsTowardTrip` — because they indicate the RPC answered, not that
 * it's down; this is also why a deterministic failure during a half-open
 * probe closes the breaker rather than reopening it.
 */
export class SorobanCircuitBreaker {
  private state: CircuitState = 'closed';
  private failureTimestamps: number[] = [];
  private openedAt = 0;
  private halfOpenProbeInFlight = false;

  constructor(private readonly options: SorobanCircuitBreakerOptions) {}

  getState(): CircuitState {
    this.maybeTransitionToHalfOpen();
    return this.state;
  }

  /**
   * Call before attempting the RPC operation. Throws a 503 if the breaker
   * won't let this call through; otherwise reserves the single half-open
   * probe slot when the breaker just became half-open.
   */
  beforeCall(methodName: string): void {
    this.maybeTransitionToHalfOpen();

    if (this.state === 'open') {
      throw new ServiceUnavailableException(
        `Soroban RPC circuit breaker is open; failing fast for "${methodName}" without retrying.`,
      );
    }

    if (this.state === 'half_open') {
      if (this.halfOpenProbeInFlight) {
        throw new ServiceUnavailableException(
          `Soroban RPC circuit breaker is half-open and already probing; failing fast for "${methodName}".`,
        );
      }
      this.halfOpenProbeInFlight = true;
    }
  }

  recordSuccess(): void {
    if (this.state === 'half_open') {
      this.halfOpenProbeInFlight = false;
      this.transitionTo('closed');
      this.failureTimestamps = [];
      return;
    }
    // closed: nothing to reset — the window prunes old failures on its own.
  }

  /**
   * @param countsTowardTrip false for deterministic errors (4xx, contract
   * rejections) — the RPC responded, so this isn't evidence it's down.
   */
  recordFailure(countsTowardTrip: boolean): void {
    if (this.state === 'half_open') {
      this.halfOpenProbeInFlight = false;
      if (countsTowardTrip) {
        this.transitionTo('open');
        this.openedAt = Date.now();
      } else {
        // The probe got a response (just a rejection) — the RPC is up.
        this.transitionTo('closed');
        this.failureTimestamps = [];
      }
      return;
    }

    if (!countsTowardTrip) return;

    const now = Date.now();
    this.failureTimestamps.push(now);
    this.failureTimestamps = this.failureTimestamps.filter(
      (ts) => now - ts <= this.options.windowMs,
    );

    if (this.failureTimestamps.length >= this.options.failureThreshold) {
      this.transitionTo('open');
      this.openedAt = now;
    }
  }

  private maybeTransitionToHalfOpen(): void {
    if (
      this.state === 'open' &&
      Date.now() - this.openedAt >= this.options.cooldownMs
    ) {
      this.transitionTo('half_open');
    }
  }

  private transitionTo(next: CircuitState): void {
    if (this.state === next) return;
    this.state = next;
    this.options.onStateChange?.(next);
  }
}
