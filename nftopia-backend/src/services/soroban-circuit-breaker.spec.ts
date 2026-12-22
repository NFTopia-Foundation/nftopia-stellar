import { ServiceUnavailableException } from '@nestjs/common';
import { SorobanCircuitBreaker } from './soroban-circuit-breaker';

describe('SorobanCircuitBreaker (#812)', () => {
  const FAILURE_THRESHOLD = 3;
  const WINDOW_MS = 60_000;
  const COOLDOWN_MS = 30_000;

  let onStateChange: jest.Mock;
  let breaker: SorobanCircuitBreaker;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-01T00:00:00Z'));
    onStateChange = jest.fn();
    breaker = new SorobanCircuitBreaker({
      failureThreshold: FAILURE_THRESHOLD,
      windowMs: WINDOW_MS,
      cooldownMs: COOLDOWN_MS,
      onStateChange,
    });
  });

  afterEach(() => jest.useRealTimers());

  it('starts closed and lets calls through', () => {
    expect(breaker.getState()).toBe('closed');
    expect(() => breaker.beforeCall('getAccount')).not.toThrow();
  });

  it('stays closed and does not trip on successes', () => {
    breaker.beforeCall('getAccount');
    breaker.recordSuccess();
    expect(breaker.getState()).toBe('closed');
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it('opens after reaching the failure threshold within the window', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }

    expect(breaker.getState()).toBe('open');
    expect(onStateChange).toHaveBeenLastCalledWith('open');
  });

  it('does not count failures outside the sliding window', () => {
    breaker.beforeCall('getAccount');
    breaker.recordFailure(true);

    jest.setSystemTime(Date.now() + WINDOW_MS + 1000);

    breaker.beforeCall('getAccount');
    breaker.recordFailure(true);
    breaker.beforeCall('getAccount');
    breaker.recordFailure(true);

    // Only 2 failures within the current window (the first aged out).
    expect(breaker.getState()).toBe('closed');
  });

  it('fails fast without calling beforeCall side effects while open', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }

    expect(() => breaker.beforeCall('getAccount')).toThrow(
      ServiceUnavailableException,
    );
  });

  it('excludes deterministic (non-tripping) failures from the threshold', () => {
    for (let i = 0; i < FAILURE_THRESHOLD + 2; i++) {
      breaker.beforeCall('simulateTransaction');
      breaker.recordFailure(false);
    }

    expect(breaker.getState()).toBe('closed');
  });

  it('moves to half-open after the cooldown and closes on a successful probe', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }
    expect(breaker.getState()).toBe('open');

    jest.setSystemTime(Date.now() + COOLDOWN_MS + 1);

    expect(breaker.getState()).toBe('half_open');
    breaker.beforeCall('getAccount');
    breaker.recordSuccess();

    expect(breaker.getState()).toBe('closed');
    expect(onStateChange).toHaveBeenLastCalledWith('closed');
  });

  it('reopens immediately if the half-open probe fails with a retryable error', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }
    jest.setSystemTime(Date.now() + COOLDOWN_MS + 1);
    expect(breaker.getState()).toBe('half_open');

    breaker.beforeCall('getAccount');
    breaker.recordFailure(true);

    expect(breaker.getState()).toBe('open');
  });

  it('closes (rather than reopening) when the half-open probe fails deterministically', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }
    jest.setSystemTime(Date.now() + COOLDOWN_MS + 1);
    expect(breaker.getState()).toBe('half_open');

    breaker.beforeCall('getAccount');
    breaker.recordFailure(false);

    expect(breaker.getState()).toBe('closed');
  });

  it('only allows a single probe through while half-open', () => {
    for (let i = 0; i < FAILURE_THRESHOLD; i++) {
      breaker.beforeCall('getAccount');
      breaker.recordFailure(true);
    }
    jest.setSystemTime(Date.now() + COOLDOWN_MS + 1);
    expect(breaker.getState()).toBe('half_open');

    breaker.beforeCall('getAccount'); // consumes the single probe slot
    expect(() => breaker.beforeCall('getAccount')).toThrow(
      ServiceUnavailableException,
    );
  });
});
