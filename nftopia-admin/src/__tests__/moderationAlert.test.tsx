// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import '../i18n'
import { AppShell } from '../components/AppShell'
import { AuthContext, useAuth } from '../auth/useAuth'
import type { AuthState, AuthStore } from '../auth/authStore'
import {
  DEFAULT_BACKLOG_THRESHOLDS,
  DEFAULT_POLL_INTERVAL_MS,
  canViewModerationSummary,
  evaluateModerationBacklog,
  formatBadgeCount,
  getModerationBacklogThresholds,
  getModerationPollIntervalMs,
  parseNonNegativeInt,
  parsePositiveInt,
  unwrapModerationSummary,
} from '../moderation/moderationSummary'
import { useModerationSummary } from '../moderation/useModerationSummary'

vi.mock('../auth/useAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/useAuth')>()
  return { ...actual, useAuth: vi.fn() }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function makeStore(state: AuthState): AuthStore {
  return {
    getState: () => state,
    subscribe: () => () => {},
    restore: vi.fn(),
    login: vi.fn(),
    verifyTwoFactor: vi.fn(),
    logout: vi.fn(),
    handleUnauthorized: vi.fn(),
  }
}

const adminState: AuthState = {
  status: 'authenticated',
  user: { id: 'admin-1', email: 'admin@nftopia.io', username: null, role: 'ADMIN' },
  token: 'token-123',
}

const userState: AuthState = {
  status: 'authenticated',
  user: { id: 'user-1', email: 'user@nftopia.io', username: null, role: 'USER' },
  token: 'token-456',
}

function renderShell(state: AuthState) {
  const store = makeStore(state)
  vi.mocked(useAuth).mockReturnValue({ state: store.getState(), store })
  return render(
    <AuthContext.Provider value={store}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/dashboard" element={<h1>Dashboard</h1>} />
            <Route path="/content-flags" element={<h1>Content Flags</h1>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

/** Advances Vitest fake timers and flushes chained fetch/json/state microtasks. */
async function advancePoll(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('moderationSummary helpers', () => {
  it('allows only ADMIN and MODERATOR roles', () => {
    expect(canViewModerationSummary('ADMIN')).toBe(true)
    expect(canViewModerationSummary('MODERATOR')).toBe(true)
    expect(canViewModerationSummary('USER')).toBe(false)
    expect(canViewModerationSummary(undefined)).toBe(false)
  })

  it('parses configured thresholds and polling interval with safe fallbacks', () => {
    expect(parseNonNegativeInt('0', 5)).toBe(0)
    expect(parseNonNegativeInt('15', 5)).toBe(15)
    expect(parseNonNegativeInt('-1', 5)).toBe(5)
    expect(parseNonNegativeInt('2.5', 5)).toBe(5)
    expect(parseNonNegativeInt('abc', 5)).toBe(5)
    expect(parsePositiveInt('0', 60_000)).toBe(60_000)

    expect(
      getModerationBacklogThresholds({
        VITE_MODERATION_PENDING_THRESHOLD: '4',
        VITE_MODERATION_WAITING_THRESHOLD: '8',
        VITE_MODERATION_FAILED_THRESHOLD: '2',
      }),
    ).toEqual({ pendingFlags: 4, queueWaiting: 8, queueFailed: 2 })

    expect(getModerationBacklogThresholds({})).toEqual(DEFAULT_BACKLOG_THRESHOLDS)
    expect(getModerationPollIntervalMs({})).toBe(DEFAULT_POLL_INTERVAL_MS)
    expect(getModerationPollIntervalMs({ VITE_MODERATION_POLL_INTERVAL_MS: '15000' })).toBe(15_000)
  })

  it('evaluates thresholds with strict greater-than comparison', () => {
    expect(
      evaluateModerationBacklog({ pendingFlags: 10, queueWaiting: 20, queueFailed: 0 }),
    ).toEqual({
      isOverThreshold: false,
      pendingExceeded: false,
      waitingExceeded: false,
      failedExceeded: false,
      signature: '0:0:0',
    })

    expect(
      evaluateModerationBacklog({ pendingFlags: 11, queueWaiting: 20, queueFailed: 0 }),
    ).toMatchObject({
      isOverThreshold: true,
      pendingExceeded: true,
      waitingExceeded: false,
      failedExceeded: false,
      signature: '1:0:0',
    })

    expect(
      evaluateModerationBacklog({ pendingFlags: 0, queueWaiting: 21, queueFailed: 0 }),
    ).toMatchObject({
      isOverThreshold: true,
      waitingExceeded: true,
      signature: '0:1:0',
    })

    expect(
      evaluateModerationBacklog({ pendingFlags: 0, queueWaiting: 0, queueFailed: 1 }),
    ).toMatchObject({
      isOverThreshold: true,
      failedExceeded: true,
      signature: '0:0:1',
    })
  })

  it('unwraps nested data envelopes and ignores invalid payloads', () => {
    expect(
      unwrapModerationSummary({ data: { pendingFlags: 3, queueWaiting: 4, queueFailed: 1 } }),
    ).toEqual({ pendingFlags: 3, queueWaiting: 4, queueFailed: 1 })
    expect(unwrapModerationSummary({})).toBeNull()
    expect(unwrapModerationSummary({ pendingFlags: -1, queueWaiting: 0, queueFailed: 0 })).toBeNull()
  })

  it('caps badge display at 99+', () => {
    expect(formatBadgeCount(1)).toBe('1')
    expect(formatBadgeCount(99)).toBe('99')
    expect(formatBadgeCount(100)).toBe('99+')
  })
})

describe('useModerationSummary polling & cleanup', () => {
  it('polls on the configured interval and cleans up interval + aborts on unmount', async () => {
    vi.useFakeTimers()
    const store = makeStore(adminState)
    const signals: AbortSignal[] = []
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return Promise.resolve(
        Response.json({ pendingFlags: 2, queueWaiting: 1, queueFailed: 0 }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const { unmount } = renderHook(() =>
      useModerationSummary({
        store,
        enabled: true,
        sessionKey: 'admin-1:token-123',
        pollIntervalMs: 10_000,
      }),
    )

    await advancePoll(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await advancePoll(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Start an unresolving third request to confirm abort on unmount.
    fetchMock.mockImplementationOnce(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise(() => {
          if (init?.signal) signals.push(init.signal)
        }),
    )

    await advancePoll(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(signals[2]?.aborted).toBe(false)

    unmount()
    expect(signals[2]?.aborted).toBe(true)

    await advancePoll(30_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not restart polling when rerendered with equivalent inline thresholds', async () => {
    vi.useFakeTimers()
    const store = makeStore(adminState)
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ pendingFlags: 1, queueWaiting: 0, queueFailed: 0 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    const { rerender } = renderHook(
      ({ pending }: { pending: number }) =>
        useModerationSummary({
          store,
          enabled: true,
          sessionKey: 'admin-1:token-123',
          pollIntervalMs: 10_000,
          thresholds: { pendingFlags: pending, queueWaiting: 20, queueFailed: 0 },
        }),
      { initialProps: { pending: 10 } },
    )

    await advancePoll(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    rerender({ pending: 10 })
    await advancePoll(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('clears stale summary and dismissal when sessionKey changes', async () => {
    vi.useFakeTimers()
    const store = makeStore(adminState)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ pendingFlags: 12, queueWaiting: 0, queueFailed: 0 }))
      .mockImplementationOnce(() => new Promise(() => {}))
    vi.stubGlobal('fetch', fetchMock)

    const { result, rerender } = renderHook(
      ({ sessionKey }: { sessionKey: string }) =>
        useModerationSummary({
          store,
          enabled: true,
          sessionKey,
          pollIntervalMs: 10_000,
        }),
      { initialProps: { sessionKey: 'admin-1:token-1' } },
    )

    await advancePoll(0)
    expect(result.current.summary?.pendingFlags).toBe(12)

    act(() => {
      result.current.dismiss()
    })
    expect(result.current.isDismissed).toBe(true)

    rerender({ sessionKey: 'mod-2:token-2' })
    expect(result.current.summary).toBeNull()
    expect(result.current.isDismissed).toBe(false)
  })

  it('does not poll when disabled', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    renderHook(() =>
      useModerationSummary({
        store: makeStore(userState),
        enabled: false,
        pollIntervalMs: 10_000,
      }),
    )

    await advancePoll(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('retains the last known summary after a failed poll', async () => {
    vi.useFakeTimers()
    const store = makeStore(adminState)
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ pendingFlags: 12, queueWaiting: 0, queueFailed: 0 }))
      .mockRejectedValueOnce(new Error('network error'))
    vi.stubGlobal('fetch', fetchMock)

    const { result } = renderHook(() =>
      useModerationSummary({
        store,
        enabled: true,
        sessionKey: 'admin-1:token-123',
        pollIntervalMs: 10_000,
      }),
    )

    await advancePoll(0)
    expect(result.current.summary?.pendingFlags).toBe(12)

    await advancePoll(10_000)
    expect(result.current.summary?.pendingFlags).toBe(12)
  })
})

describe('AppShell moderation alert banner & badge', () => {
  it('shows the pending badge and alert banner linking to /content-flags when over threshold', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          Response.json({ pendingFlags: 12, queueWaiting: 5, queueFailed: 1 }),
        ),
      ),
    )

    renderShell(adminState)

    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('12')
    expect(banner.textContent).toContain('1')

    const reviewLink = within(banner).getByRole('link', { name: /review queue/i })
    expect(reviewLink.getAttribute('href')).toBe('/content-flags')

    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    const flagsLink = within(nav).getByRole('link', { name: /content flags/i })
    expect(within(flagsLink).getByText('12')).toBeTruthy()
  })

  it('hides the banner when below threshold while still showing a non-zero pending badge', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          Response.json({ pendingFlags: 4, queueWaiting: 3, queueFailed: 0 }),
        ),
      ),
    )

    renderShell(adminState)

    const nav = screen.getByRole('navigation', { name: 'Main navigation' })
    await waitFor(() => {
      const flagsLink = within(nav).getByRole('link', { name: /content flags/i })
      expect(within(flagsLink).getByText('4')).toBeTruthy()
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('dismisses the banner for the same breach signature and re-alerts on a new breach category', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ pendingFlags: 12, queueWaiting: 0, queueFailed: 0 }))
      .mockResolvedValueOnce(Response.json({ pendingFlags: 15, queueWaiting: 0, queueFailed: 0 }))
      .mockResolvedValueOnce(Response.json({ pendingFlags: 15, queueWaiting: 0, queueFailed: 2 }))
    vi.stubGlobal('fetch', fetchMock)

    renderShell(adminState)
    await advancePoll(0)

    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /dismiss moderation alert/i }))
    expect(screen.queryByRole('alert')).toBeNull()

    // Same breach category (pending only) remains dismissed.
    await advancePoll(DEFAULT_POLL_INTERVAL_MS)
    expect(screen.queryByRole('alert')).toBeNull()

    // New breach category (failed > 0) re-surfaces the alert.
    await advancePoll(DEFAULT_POLL_INTERVAL_MS)
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('re-alerts if backlog recovers below threshold and later breaches again', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ pendingFlags: 12, queueWaiting: 0, queueFailed: 0 }))
      .mockResolvedValueOnce(Response.json({ pendingFlags: 2, queueWaiting: 0, queueFailed: 0 }))
      .mockResolvedValueOnce(Response.json({ pendingFlags: 14, queueWaiting: 0, queueFailed: 0 }))
    vi.stubGlobal('fetch', fetchMock)

    renderShell(adminState)
    await advancePoll(0)

    fireEvent.click(screen.getByRole('button', { name: /dismiss moderation alert/i }))
    expect(screen.queryByRole('alert')).toBeNull()

    // Recovery resets dismissal.
    await advancePoll(DEFAULT_POLL_INTERVAL_MS)
    expect(screen.queryByRole('alert')).toBeNull()

    // Subsequent breach alerts again.
    await advancePoll(DEFAULT_POLL_INTERVAL_MS)
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('does not poll for unauthorized roles', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    renderShell(userState)
    await advancePoll(0)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
