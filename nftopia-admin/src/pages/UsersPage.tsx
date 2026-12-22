import { useCallback, useEffect, useMemo, useState } from 'react'
import { API_BASE_URL } from '../auth/authApi'
import { createAuthorizedFetch } from '../auth/authorizedFetch'
import { useAuth } from '../auth/useAuth'
import { DataTable, type Column } from '../components/DataTable'
import { BanUserDialog } from '../components/BanUserDialog'
import { UserDetailModal, type UserDetailData } from '../components/UserDetailModal'
import { mapWithConcurrency } from '../utils/concurrency'

const BULK_BAN_CONCURRENCY = 4

export interface BulkBanUserResult {
  user: UserSummary
  status: 'succeeded' | 'failed'
  error?: string
}

async function extractBanErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return `Ban failed with status ${res.status}`
  try {
    const parsed = JSON.parse(text) as { message?: string | string[]; error?: string }
    if (Array.isArray(parsed.message) && parsed.message.length > 0) {
      return parsed.message.join(', ')
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error
    }
  } catch {
    // Non-JSON response; use raw text below
  }
  return text
}

export interface UserSummary {
  id: string
  username?: string
  email?: string
  walletAddress?: string
  address?: string
  role: string
  isBanned: boolean
  isEmailVerified?: boolean
  twoFactorEnabled?: boolean
  createdAt: string
  lastLoginAt?: string
}

interface UsersApiResponse {
  users: UserSummary[]
  total: number
}

function unwrapUsers(body: unknown): UsersApiResponse {
  const candidate = body as UsersApiResponse | { data: UsersApiResponse }
  if ('users' in candidate) return candidate
  if (candidate.data && 'users' in candidate.data) return candidate.data
  return { users: [], total: 0 }
}

function unwrapDetail(body: unknown): UserDetailData | null {
  const candidate = body as UserDetailData | { data: UserDetailData }
  if ('user' in candidate) return candidate
  if (candidate.data && 'user' in candidate.data) return candidate.data
  return null
}

export default function UsersPage() {
  const { state, store } = useAuth()
  const api = useMemo(() => createAuthorizedFetch(store), [store])
  const authState = state ?? store.getState()
  const currentAdminId =
    authState?.status === 'authenticated' ? (authState.user?.id ?? null) : null

  // Filters & Pagination State
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'banned'>('all')
  const [page, setPage] = useState(1)
  const pageSize = 15

  // Data State
  const [users, setUsers] = useState<UserSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  // Multi-select & Bulk Ban State
  const [selected, setSelected] = useState<string[]>([])
  const [selectedUsersMap, setSelectedUsersMap] = useState<Record<string, UserSummary>>({})
  const [banBulkTargets, setBanBulkTargets] = useState<UserSummary[]>([])
  const [banProgress, setBanProgress] = useState<{ completed: number; total: number } | null>(null)
  const [bulkBanResults, setBulkBanResults] = useState<BulkBanUserResult[] | null>(null)

  // Modals State
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null)
  const [detailModalOpen, setDetailModalOpen] = useState(false)
  const [detailData, setDetailData] = useState<UserDetailData | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const [banUserTarget, setBanUserTarget] = useState<UserSummary | null>(null)
  const [banDialogOpen, setBanDialogOpen] = useState(false)
  const [banning, setBanning] = useState(false)
  const [banError, setBanError] = useState<string | null>(null)

  const [unbanning, setUnbanning] = useState(false)

  const isUserSelectable = useCallback(
    (user: Pick<UserSummary, 'id' | 'isBanned'>) =>
      !user.isBanned && (currentAdminId === null || user.id !== currentAdminId),
    [currentAdminId],
  )

  // Debounce search input by 300ms
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search)
    }, 300)
    return () => clearTimeout(handler)
  }, [search])

  // Keep pagination in sync with every filter so a new result set starts at page 1.
  useEffect(() => {
    setPage(1)
  }, [debouncedSearch, statusFilter])

  // Load users list
  const loadUsers = useCallback(async (): Promise<UserSummary[] | null> => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim())
      if (statusFilter !== 'all') params.append('status', statusFilter)
      params.append('limit', String(pageSize))
      params.append('offset', String((page - 1) * pageSize))

      const res = await api(`${API_BASE_URL}/admin/users?${params.toString()}`)
      if (!res.ok) {
        throw new Error(`Failed to load users: HTTP ${res.status}`)
      }
      const data = unwrapUsers(await res.json())
      const nextUsers = data.users ?? []
      setUsers(nextUsers)
      setTotal(data.total ?? 0)
      return nextUsers
    } catch {
      setError('Unable to load users. Please check your connection.')
      return null
    } finally {
      setLoading(false)
    }
  }, [api, debouncedSearch, statusFilter, page])

  useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  const selectableUsersOnPage = useMemo(
    () => users.filter(isUserSelectable),
    [users, isUserSelectable],
  )

  const selectedTargets = useMemo(() => {
    const byId = new Map<string, UserSummary>()
    for (const user of users) {
      byId.set(user.id, user)
    }
    return selected
      .map((id) => byId.get(id) ?? selectedUsersMap[id])
      .filter((u): u is UserSummary => Boolean(u && isUserSelectable(u)))
  }, [selected, selectedUsersMap, users, isUserSelectable])

  const selectedOnPageCount = useMemo(
    () => selectableUsersOnPage.filter((u) => selected.includes(u.id)).length,
    [selectableUsersOnPage, selected],
  )

  const allOnPageSelected =
    selectableUsersOnPage.length > 0 && selectedOnPageCount === selectableUsersOnPage.length
  const someOnPageSelected =
    selectedOnPageCount > 0 && selectedOnPageCount < selectableUsersOnPage.length

  const toggleSelectUser = (user: UserSummary) => {
    if (!isUserSelectable(user)) return
    setSelected((prev) =>
      prev.includes(user.id) ? prev.filter((id) => id !== user.id) : [...prev, user.id],
    )
    setSelectedUsersMap((prev) => {
      if (user.id in prev) {
        const next = { ...prev }
        delete next[user.id]
        return next
      }
      return { ...prev, [user.id]: user }
    })
  }

  const handleToggleSelectAllOnPage = () => {
    if (selectableUsersOnPage.length === 0) return
    const pageIds = new Set(selectableUsersOnPage.map((u) => u.id))
    if (allOnPageSelected) {
      setSelected((prev) => prev.filter((id) => !pageIds.has(id)))
      setSelectedUsersMap((prev) => {
        const next = { ...prev }
        for (const id of pageIds) {
          delete next[id]
        }
        return next
      })
    } else {
      setSelected((prev) => {
        const merged = new Set(prev)
        for (const u of selectableUsersOnPage) {
          merged.add(u.id)
        }
        return Array.from(merged)
      })
      setSelectedUsersMap((prev) => {
        const next = { ...prev }
        for (const u of selectableUsersOnPage) {
          next[u.id] = u
        }
        return next
      })
    }
  }

  const clearSelection = () => {
    setSelected([])
    setSelectedUsersMap({})
  }

  // Load detailed record for user modal
  const loadUserDetails = useCallback(
    async (userId: string) => {
      setDetailLoading(true)
      setDetailError(null)
      try {
        const res = await api(`${API_BASE_URL}/admin/users/${userId}`)
        if (!res.ok) {
          throw new Error(`Failed to load user details: HTTP ${res.status}`)
        }
        const data = unwrapDetail(await res.json())
        setDetailData(data)
      } catch {
        setDetailError('Unable to load full user details and moderation history.')
      } finally {
        setDetailLoading(false)
      }
    },
    [api],
  )

  const openUserDetail = (user: UserSummary) => {
    setSelectedUserId(user.id)
    setDetailModalOpen(true)
    void loadUserDetails(user.id)
  }

  const closeUserDetail = () => {
    setDetailModalOpen(false)
    setSelectedUserId(null)
    setDetailData(null)
  }

  const handleOpenBan = (targetUser: { id: string; username?: string; email?: string }) => {
    if (currentAdminId !== null && targetUser.id === currentAdminId) {
      setError('You cannot ban your own account.')
      return
    }
    const existingUser = users.find((u) => u.id === targetUser.id)
    if (existingUser?.isBanned) {
      setError('User is already banned.')
      return
    }

    setBanBulkTargets([])
    setBanUserTarget({
      id: targetUser.id,
      username: targetUser.username,
      email: targetUser.email,
      role: existingUser?.role ?? 'USER',
      isBanned: false,
      createdAt: existingUser?.createdAt ?? '',
    })
    setBanError(null)
    setBanProgress(null)
    setBanDialogOpen(true)
  }

  const handleOpenBulkBan = () => {
    const eligibleTargets = selectedTargets.filter(isUserSelectable)
    if (eligibleTargets.length === 0) return

    setBanUserTarget(null)
    setBanBulkTargets(eligibleTargets)
    setBanError(null)
    setBanProgress(null)
    setBanDialogOpen(true)
  }

  const banUserRequest = async (userId: string, reason: string): Promise<void> => {
    const res = await api(`${API_BASE_URL}/admin/users/${userId}/ban`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    })
    if (!res.ok) {
      throw new Error(await extractBanErrorMessage(res))
    }
  }

  const handleBanSubmit = async (reason: string) => {
    if (banBulkTargets.length > 0) {
      const targets = banBulkTargets.filter(isUserSelectable)
      if (targets.length === 0) {
        setBanDialogOpen(false)
        setBanBulkTargets([])
        return
      }

      setBanning(true)
      setBanError(null)
      setBulkBanResults(null)
      setSuccessMessage(null)
      setBanProgress({ completed: 0, total: targets.length })

      let completed = 0
      try {
        const settled = await mapWithConcurrency(
          targets,
          BULK_BAN_CONCURRENCY,
          async (target) => {
            try {
              await banUserRequest(target.id, reason)
              return target
            } finally {
              completed += 1
              setBanProgress({ completed, total: targets.length })
            }
          },
        )

        const results: BulkBanUserResult[] = settled.map((outcome, index) => {
          const target = targets[index]
          if (outcome.status === 'fulfilled') {
            return { user: target, status: 'succeeded' }
          }
          return {
            user: target,
            status: 'failed',
            error:
              outcome.reason instanceof Error
                ? outcome.reason.message
                : 'Failed to ban user.',
          }
        })

        const succeededIds = new Set(
          results.filter((r) => r.status === 'succeeded').map((r) => r.user.id),
        )
        const failedIds = results
          .filter((r) => r.status === 'failed')
          .map((r) => r.user.id)

        // Refresh list from server after bulk execution
        const refreshedUsers = await loadUsers()
        const refreshedById = new Map((refreshedUsers ?? []).map((u) => [u.id, u]))

        // Retain only failed users that remain selectable after refresh
        const remainingSelectedIds = failedIds.filter((id) => {
          const refreshed = refreshedById.get(id)
          return refreshed ? isUserSelectable(refreshed) : true
        })

        setSelected(remainingSelectedIds)
        setSelectedUsersMap((prev) => {
          const next: Record<string, UserSummary> = {}
          for (const id of remainingSelectedIds) {
            const entry = refreshedById.get(id) ?? prev[id]
            if (entry) next[id] = entry
          }
          return next
        })

        if (selectedUserId && succeededIds.has(selectedUserId)) {
          void loadUserDetails(selectedUserId)
        }

        setBulkBanResults(results)
        setBanDialogOpen(false)
        setBanBulkTargets([])
      } finally {
        setBanning(false)
        setBanProgress(null)
      }
      return
    }

    if (!banUserTarget) return
    if (!isUserSelectable(banUserTarget)) {
      setBanError(
        currentAdminId !== null && banUserTarget.id === currentAdminId
          ? 'You cannot ban your own account.'
          : 'User is already banned.',
      )
      return
    }

    setBanning(true)
    setBanError(null)
    try {
      await banUserRequest(banUserTarget.id, reason)

      // Update in-memory users list immediately
      setUsers((prev) =>
        prev.map((u) => (u.id === banUserTarget.id ? { ...u, isBanned: true } : u)),
      )
      setSelected((prev) => prev.filter((id) => id !== banUserTarget.id))
      setSelectedUsersMap((prev) => {
        if (!(banUserTarget.id in prev)) return prev
        const next = { ...prev }
        delete next[banUserTarget.id]
        return next
      })

      // If detail modal is open for this user, refresh or update detail
      if (selectedUserId === banUserTarget.id) {
        void loadUserDetails(banUserTarget.id)
      }

      setBanDialogOpen(false)
      setBanUserTarget(null)
      setSuccessMessage(`User successfully banned.`)
      setTimeout(() => setSuccessMessage(null), 4000)
    } catch (err: unknown) {
      setBanError(
        err instanceof Error ? err.message : 'Failed to ban user. Please try again.',
      )
    } finally {
      setBanning(false)
    }
  }

  const handleUnban = async (targetUser: { id: string; username?: string; email?: string }) => {
    const displayName = targetUser.username || targetUser.email || targetUser.id
    if (!window.confirm(`Are you sure you want to unban ${displayName}?`)) {
      return
    }

    setUnbanning(true)
    try {
      const res = await api(`${API_BASE_URL}/admin/users/${targetUser.id}/unban`, {
        method: 'PUT',
      })
      if (!res.ok) {
        throw new Error(`Unban failed with status ${res.status}`)
      }

      // Update in-memory users list immediately
      setUsers((prev) =>
        prev.map((u) => (u.id === targetUser.id ? { ...u, isBanned: false } : u)),
      )

      // If detail modal is open for this user, refresh detail
      if (selectedUserId === targetUser.id) {
        void loadUserDetails(targetUser.id)
      }

      setSuccessMessage(`User successfully unbanned.`)
      setTimeout(() => setSuccessMessage(null), 4000)
    } catch {
      alert('Failed to unban user. Please try again.')
    } finally {
      setUnbanning(false)
    }
  }

  // Columns definition for DataTable
  const columns: Column<UserSummary>[] = [
    {
      key: 'select',
      headerClassName: 'w-10',
      className: 'w-10',
      header: (
        <div
          className="flex items-center"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
          }}
        >
          <input
            ref={(el) => {
              if (el) {
                el.indeterminate = someOnPageSelected
              }
            }}
            type="checkbox"
            aria-label="Select all users on page"
            checked={allOnPageSelected}
            disabled={loading || selectableUsersOnPage.length === 0}
            onChange={handleToggleSelectAllOnPage}
            className="h-4 w-4 rounded border-white/20 bg-slate-900 text-cyan-500 focus:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
          />
        </div>
      ),
      render: (user) => {
        const isSelf = currentAdminId !== null && user.id === currentAdminId
        const disabled = !isUserSelectable(user)
        const displayName = user.username || user.email || user.id
        return (
          <div
            className="flex items-center"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
            }}
          >
            <input
              type="checkbox"
              aria-label={`Select ${displayName}`}
              checked={!disabled && selected.includes(user.id)}
              disabled={disabled}
              title={
                isSelf
                  ? 'You cannot select your own account'
                  : user.isBanned
                    ? 'User is already banned'
                    : undefined
              }
              onChange={() => toggleSelectUser(user)}
              className="h-4 w-4 rounded border-white/20 bg-slate-900 text-cyan-500 focus:ring-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
            />
          </div>
        )
      },
    },
    {
      key: 'user',
      header: 'User',
      render: (user) => {
        const isSelf = currentAdminId !== null && user.id === currentAdminId
        return (
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 font-semibold text-cyan-300 text-xs">
              {(user.username?.[0] || user.email?.[0] || 'U').toUpperCase()}
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <p className="font-semibold text-white">{user.username || '—'}</p>
                {isSelf && (
                  <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                    You
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">{user.email || 'No email'}</p>
            </div>
          </div>
        )
      },
    },
    {
      key: 'wallet',
      header: 'Stellar Wallet',
      render: (user) => {
        const address = user.walletAddress || user.address
        if (!address) {
          return <span className="text-xs text-slate-500">Not linked</span>
        }
        return (
          <span className="font-mono text-xs text-slate-300">
            {address.slice(0, 6)}…{address.slice(-6)}
          </span>
        )
      },
    },
    {
      key: 'role',
      header: 'Role',
      render: (user) => (
        <span className="inline-block rounded border border-white/10 bg-slate-800 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-300">
          {user.role}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (user) =>
        user.isBanned ? (
          <span className="inline-flex items-center rounded-md border border-red-500/30 bg-red-500/20 px-2 py-0.5 text-xs font-semibold text-red-300">
            Banned
          </span>
        ) : (
          <span className="inline-flex items-center rounded-md border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 text-xs font-semibold text-emerald-300">
            Active
          </span>
        ),
    },
    {
      key: 'joined',
      header: 'Joined',
      render: (user) => (
        <span className="text-xs text-slate-400">
          {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '—'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      className: 'text-right',
      render: (user) => (
        <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => openUserDetail(user)}
            className="rounded-lg border border-white/10 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            Details
          </button>
          {user.isBanned ? (
            <button
              type="button"
              onClick={() => handleUnban(user)}
              disabled={unbanning}
              className="rounded-lg bg-emerald-600/80 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
            >
              Unban
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleOpenBan(user)}
              disabled={currentAdminId !== null && user.id === currentAdminId}
              title={
                currentAdminId !== null && user.id === currentAdminId
                  ? 'You cannot ban your own account'
                  : undefined
              }
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Ban
            </button>
          )}
        </div>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold text-white md:text-3xl">
              User Management
            </h1>
            <span className="rounded-full border border-cyan-500/30 bg-cyan-500/15 px-2.5 py-0.5 text-xs font-semibold text-cyan-300">
              {total} Total
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            Search, inspect account profiles, examine Stellar wallets, and manage ban status.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {selectedTargets.length > 0 && (
            <>
              <span
                className="rounded-full border border-white/10 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200"
                aria-live="polite"
              >
                {selectedTargets.length} selected
              </span>
              <button
                type="button"
                onClick={clearSelection}
                disabled={banning}
                className="rounded-lg border border-white/10 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
              >
                Clear
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleOpenBulkBan}
            disabled={selectedTargets.length === 0 || banning}
            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Ban selected
          </button>
        </div>
      </header>

      {/* Notifications */}
      {successMessage && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs font-medium text-emerald-300"
        >
          {successMessage}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs font-medium text-red-300"
        >
          {error}
        </div>
      )}

      {bulkBanResults && bulkBanResults.length > 0 && (() => {
        const succeededCount = bulkBanResults.filter((r) => r.status === 'succeeded').length
        const failedCount = bulkBanResults.filter((r) => r.status === 'failed').length
        const toneClasses =
          failedCount === 0
            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            : succeededCount > 0
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              : 'border-red-500/30 bg-red-500/10 text-red-200'

        const summaryHeading =
          failedCount === 0
            ? `Banned ${succeededCount} ${succeededCount === 1 ? 'user' : 'users'} successfully.`
            : succeededCount > 0
              ? `Bulk ban partially completed: ${succeededCount} succeeded, ${failedCount} failed.`
              : `Bulk ban failed: 0 succeeded, ${failedCount} failed.`

        return (
          <div
            role={failedCount > 0 ? 'alert' : 'status'}
            aria-label="Bulk ban results"
            className={`rounded-xl border p-4 text-xs ${toneClasses}`}
          >
            <div className="flex items-start justify-between gap-3">
              <p className="font-semibold">{summaryHeading}</p>
              <button
                type="button"
                onClick={() => setBulkBanResults(null)}
                aria-label="Dismiss bulk ban results"
                className="rounded p-0.5 text-current opacity-70 transition hover:opacity-100"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <ul className="mt-2.5 flex flex-col gap-1.5">
              {bulkBanResults.map((result) => {
                const name = result.user.username || result.user.email || result.user.id
                return (
                  <li
                    key={result.user.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-slate-900/50 px-3 py-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-white">{name}</span>
                      {result.status === 'failed' && result.error ? (
                        <span className="text-red-300">— {result.error}</span>
                      ) : null}
                    </div>
                    {result.status === 'succeeded' ? (
                      <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                        Banned
                      </span>
                    ) : (
                      <span className="rounded bg-red-500/20 px-2 py-0.5 text-[11px] font-semibold text-red-300">
                        Failed
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })()}

      {/* Filter and Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-800/40 p-3">
        {/* Search Input */}
        <div className="relative min-w-[260px] flex-1 sm:max-w-md">
          <svg
            className="absolute left-3 top-2.5 h-4 w-4 text-slate-400"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by username, email, or wallet address…"
            aria-label="Search users"
            className="w-full rounded-lg border border-white/10 bg-slate-900/80 py-2 pl-9 pr-3 text-xs text-white placeholder-slate-400 focus:border-cyan-400 focus:outline-none focus:ring-1 focus:ring-cyan-400"
          />
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-slate-900/60 p-1 text-xs">
          {(['all', 'active', 'banned'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => {
                setStatusFilter(status)
                setPage(1)
                clearSelection()
              }}
              className={`rounded-md px-3 py-1 font-medium capitalize transition ${
                statusFilter === status
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {status}
            </button>
          ))}
        </div>
      </div>

      {/* Reusable Data Table */}
      <DataTable<UserSummary>
        ariaLabel="Users Table"
        columns={columns}
        data={users}
        keyExtractor={(user) => user.id}
        loading={loading}
        onRowClick={openUserDetail}
        emptyMessage={
          debouncedSearch || statusFilter !== 'all'
            ? 'No users match your search and filter criteria.'
            : 'No users registered yet.'
        }
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
      />

      {/* User Detail Modal */}
      <UserDetailModal
        open={detailModalOpen}
        userId={selectedUserId}
        loading={detailLoading}
        error={detailError}
        detail={detailData}
        onClose={closeUserDetail}
        onBanClick={(u) => handleOpenBan(u)}
        onUnbanClick={(u) => handleUnban(u)}
        unbanning={unbanning}
        disableBan={selectedUserId !== null && selectedUserId === currentAdminId}
      />

      {/* Ban User Dialog */}
      <BanUserDialog
        open={banDialogOpen}
        user={banUserTarget}
        users={banBulkTargets}
        submitting={banning}
        progress={banProgress}
        error={banError}
        onClose={() => {
          if (!banning) {
            setBanDialogOpen(false)
            setBanUserTarget(null)
            setBanBulkTargets([])
            setBanError(null)
            setBanProgress(null)
          }
        }}
        onSubmit={handleBanSubmit}
      />
    </div>
  )
}
