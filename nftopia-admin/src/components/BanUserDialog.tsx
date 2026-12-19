import { useMemo, useState } from 'react'

export interface BanTargetUser {
  id: string
  username?: string
  email?: string
}

export interface BanUserDialogProps {
  open: boolean
  user?: BanTargetUser | null
  users?: BanTargetUser[]
  submitting?: boolean
  progress?: { completed: number; total: number } | null
  error?: string | null
  onClose: () => void
  onSubmit: (reason: string) => void | Promise<void>
}

function formatTargetName(target: BanTargetUser): string {
  return target.username || target.email || target.id
}

/**
 * Modal dialog that enforces capturing a required reason and explicit confirmation
 * before banning one or more user accounts.
 */
export function BanUserDialog({ open, user = null, users, ...props }: BanUserDialogProps) {
  const targets = useMemo(() => {
    if (users && users.length > 0) return users
    if (user) return [user]
    return []
  }, [users, user])

  if (!open || targets.length === 0) {
    return null
  }

  const isBulk = Boolean(users && users.length > 0) && (users!.length > 1 || !user)
  const formKey = `${isBulk ? 'bulk' : 'single'}:${targets.map((t) => t.id).join(',')}`

  return <BanUserDialogForm key={formKey} {...props} targets={targets} isBulk={isBulk} />
}

function BanUserDialogForm({
  targets,
  isBulk,
  submitting = false,
  progress = null,
  error = null,
  onClose,
  onSubmit,
}: Omit<BanUserDialogProps, 'open' | 'user' | 'users'> & {
  targets: BanTargetUser[]
  isBulk: boolean
}) {
  const [reason, setReason] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)

  const primaryTarget = targets[0]
  const displayName = formatTargetName(primaryTarget)
  const isMultiTarget = isBulk || targets.length > 1
  const requiredReasonMessage = isMultiTarget
    ? 'A reason is required to ban the selected users.'
    : 'A reason is required to ban a user.'

  const handleProceed = () => {
    const trimmed = reason.trim()
    if (!trimmed) {
      setValidationError(requiredReasonMessage)
      return
    }
    setValidationError(null)
    setConfirming(true)
  }

  const handleConfirm = async () => {
    const trimmed = reason.trim()
    if (!trimmed) {
      setValidationError(requiredReasonMessage)
      return
    }
    await onSubmit(trimmed)
  }

  const title =
    targets.length > 1 ? `Ban ${targets.length} User Accounts` : 'Ban User Account'

  const submitLabel = submitting
    ? progress && progress.total > 1
      ? `Banning ${progress.completed} of ${progress.total}…`
      : targets.length > 1
        ? 'Banning Users…'
        : 'Banning User…'
    : targets.length > 1
      ? `Confirm Ban (${targets.length})`
      : 'Confirm Ban'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ban-user-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-red-500/20 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-red-500/20 text-red-400">
                <svg
                  aria-hidden="true"
                  className="h-4 w-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"
                  />
                </svg>
              </span>
              <h2 id="ban-user-title" className="text-lg font-semibold text-white">
                {title}
              </h2>
            </div>
            {isMultiTarget ? (
              <p className="mt-1 text-sm text-slate-400">
                Selected accounts:{' '}
                <span className="font-medium text-slate-200">
                  {targets.length} {targets.length === 1 ? 'user' : 'users'}
                </span>
              </p>
            ) : (
              <p className="mt-1 text-sm text-slate-400">
                User: <span className="font-medium text-slate-200">{displayName}</span>
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            aria-label="Close dialog"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          {isMultiTarget ? (
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-slate-300">
                Accounts to Ban ({targets.length})
              </p>
              <ul
                aria-label="Users to ban"
                className="mt-1.5 max-h-40 divide-y divide-white/5 overflow-y-auto rounded-lg border border-white/10 bg-slate-800/50"
              >
                {targets.map((target) => {
                  const label = formatTargetName(target)
                  const secondary =
                    target.username && target.email ? target.email : target.id
                  return (
                    <li
                      key={target.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-white">{label}</span>
                      <span className="truncate font-mono text-[11px] text-slate-400">
                        {secondary}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}

          <div>
            <label
              htmlFor="ban-reason-input"
              className="block text-xs font-medium uppercase tracking-wider text-slate-300"
            >
              Reason for Ban <span className="text-red-400">*</span>
            </label>
            <p className="mt-0.5 text-xs text-slate-400">
              {isMultiTarget
                ? 'This reason will be recorded in the audit trail for every selected user.'
                : 'Provide context for other administrators and the audit trail.'}
            </p>
            <textarea
              id="ban-reason-input"
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                if (validationError) setValidationError(null)
              }}
              disabled={confirming || submitting}
              placeholder="e.g. Malicious auction activity, fraudulent payment attempts, or terms of service violation..."
              className="mt-1.5 w-full rounded-lg border border-white/10 bg-slate-800/80 p-3 text-sm text-white placeholder-slate-500 focus:border-red-500/50 focus:outline-none focus:ring-1 focus:ring-red-500/50 disabled:opacity-50"
            />
            {validationError ? (
              <p role="alert" className="mt-1 text-xs text-red-400">
                {validationError}
              </p>
            ) : null}
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
            >
              {error}
            </p>
          ) : null}

          {confirming ? (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5">
              <p className="text-xs font-semibold text-red-300">
                Warning: Immediate Account Suspension
              </p>
              <p className="mt-1 text-xs text-red-200/90 leading-relaxed">
                {targets.length > 1 ? (
                  <>
                    Are you sure you want to ban{' '}
                    <strong className="text-white">{targets.length} selected users</strong>?
                    These accounts will be immediately prevented from logging in, creating
                    listings, and interacting with marketplace contracts.
                  </>
                ) : (
                  <>
                    Are you sure you want to ban{' '}
                    <strong className="text-white">{displayName}</strong>? The user will be
                    immediately prevented from logging in, creating listings, and interacting
                    with marketplace contracts.
                  </>
                )}
              </p>
            </div>
          ) : null}
        </div>

        <div className="mt-6 flex items-center justify-end gap-3 border-t border-white/10 pt-4">
          <button
            type="button"
            onClick={confirming ? () => setConfirming(false) : onClose}
            disabled={submitting}
            className="rounded-lg border border-white/10 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-40"
          >
            {confirming ? 'Back to Reason' : 'Cancel'}
          </button>

          {confirming ? (
            <button
              type="button"
              onClick={handleConfirm}
              disabled={submitting}
              className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-500 disabled:opacity-40"
            >
              {submitLabel}
            </button>
          ) : (
            <button
              type="button"
              onClick={handleProceed}
              disabled={submitting}
              className="rounded-lg bg-red-600/90 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-500 disabled:opacity-40"
            >
              Continue to Confirmation
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
