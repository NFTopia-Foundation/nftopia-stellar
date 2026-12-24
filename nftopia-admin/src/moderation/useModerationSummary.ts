import { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE_URL } from '../auth/authApi'
import { createAuthorizedFetch } from '../auth/authorizedFetch'
import type { AuthStore } from '../auth/authStore'
import {
  evaluateModerationBacklog,
  fetchModerationSummary,
  getModerationBacklogThresholds,
  getModerationPollIntervalMs,
  type ModerationBacklogStatus,
  type ModerationBacklogThresholds,
  type ModerationSummary,
} from './moderationSummary'

export interface UseModerationSummaryOptions {
  store: AuthStore
  enabled: boolean
  /** Changes when the active user session changes, clearing stale counts and dismissals. */
  sessionKey?: string | null
  pollIntervalMs?: number
  thresholds?: ModerationBacklogThresholds
  baseUrl?: string
}

export interface UseModerationSummaryResult {
  summary: ModerationSummary | null
  thresholds: ModerationBacklogThresholds
  backlog: ModerationBacklogStatus
  isDismissed: boolean
  dismiss: () => void
}

/**
 * Polls `GET /admin/ai/moderation/summary` on a modest interval with full
 * cleanup (clears interval and aborts in-flight requests on unmount), no
 * overlapping requests, and category-scoped banner dismissal that resets
 * automatically once the backlog recovers or the session changes.
 *
 * Time Complexity: O(1) per poll cycle
 * Space Complexity: O(1)
 */
export function useModerationSummary({
  store,
  enabled,
  sessionKey = null,
  pollIntervalMs,
  thresholds,
  baseUrl = API_BASE_URL,
}: UseModerationSummaryOptions): UseModerationSummaryResult {
  const api = useMemo(() => createAuthorizedFetch(store), [store])
  const resolvedInterval = useMemo(
    () => pollIntervalMs ?? getModerationPollIntervalMs(),
    [pollIntervalMs],
  )
  // Memoize by primitive fields so inline threshold objects do not restart polling.
  const envThresholds = useMemo(() => getModerationBacklogThresholds(), [])
  const pendingThreshold = thresholds?.pendingFlags ?? envThresholds.pendingFlags
  const waitingThreshold = thresholds?.queueWaiting ?? envThresholds.queueWaiting
  const failedThreshold = thresholds?.queueFailed ?? envThresholds.queueFailed
  const resolvedThresholds = useMemo<ModerationBacklogThresholds>(
    () => ({
      pendingFlags: pendingThreshold,
      queueWaiting: waitingThreshold,
      queueFailed: failedThreshold,
    }),
    [pendingThreshold, waitingThreshold, failedThreshold],
  )

  const activeScope = enabled ? (sessionKey ?? '__active__') : null
  const [summaryEntry, setSummaryEntry] = useState<{
    scope: string
    data: ModerationSummary
  } | null>(null)
  const [dismissedEntry, setDismissedEntry] = useState<{
    scope: string
    signature: string
  } | null>(null)

  useEffect(() => {
    if (activeScope === null) return undefined

    let cancelled = false
    let inFlight = false
    let activeController: AbortController | null = null

    const poll = async () => {
      if (cancelled || inFlight) return
      inFlight = true
      const controller = new AbortController()
      activeController = controller

      try {
        const next = await fetchModerationSummary(api, baseUrl, controller.signal)
        if (cancelled || !next) return

        setSummaryEntry({ scope: activeScope, data: next })
        // Reset dismissal once the backlog drops back within thresholds so a
        // future breach notifies moderators again.
        if (!evaluateModerationBacklog(next, resolvedThresholds).isOverThreshold) {
          setDismissedEntry(null)
        }
      } catch {
        // Keep the last known summary on transient failures or aborts.
      } finally {
        if (activeController === controller) {
          activeController = null
        }
        inFlight = false
      }
    }

    void poll()
    const timerId = window.setInterval(() => {
      void poll()
    }, resolvedInterval)

    return () => {
      cancelled = true
      window.clearInterval(timerId)
      activeController?.abort()
    }
  }, [activeScope, api, baseUrl, resolvedInterval, resolvedThresholds])

  const effectiveSummary =
    activeScope !== null && summaryEntry?.scope === activeScope
      ? summaryEntry.data
      : null
  const backlog = useMemo(
    () => evaluateModerationBacklog(effectiveSummary, resolvedThresholds),
    [effectiveSummary, resolvedThresholds],
  )
  const isDismissed =
    activeScope !== null &&
    backlog.isOverThreshold &&
    dismissedEntry?.scope === activeScope &&
    dismissedEntry.signature === backlog.signature

  const dismiss = useCallback(() => {
    if (activeScope !== null && backlog.isOverThreshold) {
      setDismissedEntry({ scope: activeScope, signature: backlog.signature })
    }
  }, [activeScope, backlog.isOverThreshold, backlog.signature])

  return {
    summary: effectiveSummary,
    thresholds: resolvedThresholds,
    backlog,
    isDismissed,
    dismiss,
  }
}
