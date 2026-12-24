import { API_BASE_URL } from '../auth/authApi'

/** Scalar counts returned by `GET /admin/ai/moderation/summary`. */
export interface ModerationSummary {
  pendingFlags: number
  queueWaiting: number
  queueFailed: number
}

/** Backlog alert thresholds — a metric alerts when strictly greater than its threshold. */
export interface ModerationBacklogThresholds {
  pendingFlags: number
  queueWaiting: number
  queueFailed: number
}

export interface ModerationBacklogStatus {
  isOverThreshold: boolean
  pendingExceeded: boolean
  waitingExceeded: boolean
  failedExceeded: boolean
  /** Compact bit-signature of which thresholds are currently breached. */
  signature: string
}

/** Roles permitted to call `GET /admin/ai/moderation/summary`. */
export const MODERATION_SUMMARY_ROLES: readonly string[] = ['ADMIN', 'MODERATOR']

/** Default polling interval (ms) for moderation backlog status. */
export const DEFAULT_POLL_INTERVAL_MS = 60_000

/**
 * Default alert thresholds:
 * - pendingFlags > 10
 * - queueWaiting > 20
 * - queueFailed > 0 (alert on any failed moderation job)
 */
export const DEFAULT_BACKLOG_THRESHOLDS: ModerationBacklogThresholds = {
  pendingFlags: 10,
  queueWaiting: 20,
  queueFailed: 0,
}

export function canViewModerationSummary(role: string | null | undefined): boolean {
  return typeof role === 'string' && MODERATION_SUMMARY_ROLES.includes(role)
}

/** Parses a non-negative integer from env config, falling back when invalid. */
export function parseNonNegativeInt(raw: unknown, fallback: number): number {
  if (typeof raw !== 'string' && typeof raw !== 'number') return fallback
  if (raw === '') return fallback
  const value = typeof raw === 'number' ? raw : Number(raw.trim())
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return fallback
  return value
}

/** Parses a positive integer from env config, falling back when invalid. */
export function parsePositiveInt(raw: unknown, fallback: number): number {
  const parsed = parseNonNegativeInt(raw, fallback)
  return parsed > 0 ? parsed : fallback
}

export function getModerationPollIntervalMs(
  env: Record<string, unknown> = import.meta.env,
): number {
  return parsePositiveInt(env.VITE_MODERATION_POLL_INTERVAL_MS, DEFAULT_POLL_INTERVAL_MS)
}

export function getModerationBacklogThresholds(
  env: Record<string, unknown> = import.meta.env,
): ModerationBacklogThresholds {
  return {
    pendingFlags: parseNonNegativeInt(
      env.VITE_MODERATION_PENDING_THRESHOLD,
      DEFAULT_BACKLOG_THRESHOLDS.pendingFlags,
    ),
    queueWaiting: parseNonNegativeInt(
      env.VITE_MODERATION_WAITING_THRESHOLD,
      DEFAULT_BACKLOG_THRESHOLDS.queueWaiting,
    ),
    queueFailed: parseNonNegativeInt(
      env.VITE_MODERATION_FAILED_THRESHOLD,
      DEFAULT_BACKLOG_THRESHOLDS.queueFailed,
    ),
  }
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Unwraps standard backend `{ data: ... }` envelopes and validates the
 * moderation summary shape. Returns `null` for empty/unrecognized payloads so
 * unrelated mocked responses never crash the shell.
 *
 * Time Complexity: O(d) where d is envelope nesting depth (typically 0–2)
 * Space Complexity: O(1)
 */
export function unwrapModerationSummary(body: unknown): ModerationSummary | null {
  let current = body as Record<string, unknown> | null | undefined
  let depth = 0
  const maxDepth = 5

  while (
    current &&
    typeof current === 'object' &&
    depth < maxDepth &&
    !('pendingFlags' in current) &&
    'data' in current &&
    current.data &&
    typeof current.data === 'object'
  ) {
    current = current.data as Record<string, unknown>
    depth += 1
  }

  if (
    !current ||
    typeof current !== 'object' ||
    !isNonNegativeFinite(current.pendingFlags) ||
    !isNonNegativeFinite(current.queueWaiting) ||
    !isNonNegativeFinite(current.queueFailed)
  ) {
    return null
  }

  return {
    pendingFlags: current.pendingFlags,
    queueWaiting: current.queueWaiting,
    queueFailed: current.queueFailed,
  }
}

/**
 * Evaluates whether any moderation backlog metric strictly exceeds its
 * configured threshold.
 *
 * Time Complexity: O(1)
 * Space Complexity: O(1)
 */
export function evaluateModerationBacklog(
  summary: ModerationSummary | null | undefined,
  thresholds: ModerationBacklogThresholds = DEFAULT_BACKLOG_THRESHOLDS,
): ModerationBacklogStatus {
  if (!summary) {
    return {
      isOverThreshold: false,
      pendingExceeded: false,
      waitingExceeded: false,
      failedExceeded: false,
      signature: '0:0:0',
    }
  }

  const pendingExceeded = summary.pendingFlags > thresholds.pendingFlags
  const waitingExceeded = summary.queueWaiting > thresholds.queueWaiting
  const failedExceeded = summary.queueFailed > thresholds.queueFailed

  return {
    isOverThreshold: pendingExceeded || waitingExceeded || failedExceeded,
    pendingExceeded,
    waitingExceeded,
    failedExceeded,
    signature: `${Number(pendingExceeded)}:${Number(waitingExceeded)}:${Number(failedExceeded)}`,
  }
}

/** Caps nav badge display at `99+` to keep sidebar width stable. */
export function formatBadgeCount(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/**
 * Fetches `GET /admin/ai/moderation/summary` using the caller's authorized fetch.
 */
export async function fetchModerationSummary(
  fetchImpl: typeof fetch,
  baseUrl: string = API_BASE_URL,
  signal?: AbortSignal,
): Promise<ModerationSummary | null> {
  const response = await fetchImpl(`${baseUrl}/admin/ai/moderation/summary`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) {
    throw new Error(`Moderation summary request failed (${response.status})`)
  }
  const body: unknown = await response.json()
  return unwrapModerationSummary(body)
}
