# Frontend Dependency Vulnerability Audit

This document describes how dependency vulnerability scanning works for
`nftopia-frontend/`, how to triage a failing audit, and how to manage the
reviewed allowlist of accepted exceptions.

## What runs in CI

The workflow `.github/workflows/nftopia-frontend.yml` installs the frontend
dependencies and then runs `scripts/audit-with-allowlist.js`, which:

1. Detects the package manager from the lockfile (`package-lock.json` → npm,
   `pnpm-lock.yaml` → pnpm).
2. Runs `npm audit --audit-level=high --production` (or
   `pnpm audit --prod --audit-level high --json`), scoped to **production
   dependencies only** and to advisories at **high** severity or above
   (high + critical).
3. Parses the JSON report and removes any advisory covered by a valid,
   non-expired entry in `audit-allowlist.json`.
4. Fails the job (exit code 1) when any unaccepted high/critical production
   advisory remains.

The audit report is written to `audit-report.json` and uploaded as a workflow
artifact for every run.

## Allowlist file (`audit-allowlist.json`)

The allowlist is the reviewed set of accepted exceptions. It lives at
`nftopia-frontend/audit-allowlist.json` and must be updated by a pull request
that is reviewed like any other change.

Entry shape:

```json
{
  "version": 1,
  "advisories": [
    {
      "advisory_id": 12345,
      "module_name": "lodash",
      "severity": "high",
      "justification": "False positive for our usage; fix upstream in lodash@4.18.0 which we cannot adopt yet due to next@13 peer constraints.",
      "owner": "@your-handle",
      "expires_at": "2026-03-31",
      "issue": "https://github.com/NFTopia-Foundation/nftopia-stellar/issues/827"
    }
  ]
}
```

| Field | Required | Description |
|---|---|---|
| `advisory_id` | Yes* | NPM advisory ID (most precise match). |
| `id` | Yes* | Alternative to `advisory_id`. |
| `module_name` | Yes* | Package name, used when matching by module + severity. |
| `severity` | No | Match only this severity (`critical`/`high`). Omit to match any. |
| `justification` | Yes | Human-readable reason this advisory is accepted. |
| `owner` | Yes | Who is responsible for revisiting the entry (GitHub handle or team). |
| `expires_at` | Yes | Date after which the entry is treated as expired and CI fails again. |
| `issue` | No | Link to the tracking issue/PR for the fix. |

\* Match by `advisory_id`/`id` is preferred. Match by `module_name` (+ optional
`severity`) is a fallback.

Entries are **temporary**. When `expires_at` passes, CI fails again until the
entry is renewed (with a new date) or removed because the advisory was fixed.

## Triage process for a failing audit

When the audit step fails, the job output and the `audit-report.json` artifact
list the unaccepted advisories. Follow these steps:

### 1. Reproduce locally

From `nftopia-frontend/`, run the same command CI runs:

```bash
# npm (package-lock.json)
npm audit --audit-level=high --production --json

# pnpm (pnpm-lock.yaml)
pnpm audit --prod --audit-level high --json
```

Or run the triage script directly:

```bash
node scripts/audit-with-allowlist.js --report audit-report.json
```

### 2. Classify each advisory

For every unaccepted advisory, decide one of:

| Action | When |
|---|---|
| **Upgrade** | A patched version is available (`patched_in` in the report). Run `npm install <pkg>@<fixed-version>` (or `pnpm add`), update the lockfile, and re-run the audit. |
| **Backport / patch** | No fixed version satisfies our constraints. Apply a patch (e.g. `patch-package`) and document it. |
| **Accept (allowlist)** | The advisory is not exploitable in our context, or the fix is unsafe/blocked. Add an entry to `audit-allowlist.json` with justification, owner, and a short expiry. |
| **Ignore (dev-only)** | The advisory only affects dev dependencies. We scope to `--production`, so these should not appear; if they do, verify the lockfile scopes correctly. |

### 3. Apply the fix or allowlist entry

- **Fixing:** update `package.json` + lockfile, commit, re-run the audit locally until it passes, then open a PR.
- **Allowlisting:** add an entry to `audit-allowlist.json` (see schema above), commit, and open a PR. The entry must be reviewed before merging.

### 4. Verify CI passes

Re-run `node scripts/audit-with-allowlist.js` locally and confirm exit code 0,
then confirm the frontend CI workflow is green on the PR.

## Dependabot / automated security updates

`.github/dependabot.yml` enables Dependabot for `nftopia-frontend/` (npm
ecosystem, daily checks). Security updates for any severity are created
automatically as pull requests labeled `frontend`, `dependencies`, and
`security`. Major version bumps are ignored and require manual review.

When a Dependabot security update PR arrives:
1. Review the diff and changelog of the patched dependency.
2. Run the frontend test suite and the audit locally.
3. If green, merge — this may also let you remove an allowlist entry if the
   advisory is resolved.

## Severity levels

- `critical`: immediate remediation; do not allowlist without strong justification.
- `high`: remediate promptly; allowlist only with a short expiry and owner.
- `moderate` / `low`: reported but do not fail CI.

## Related

- `.github/workflows/nftopia-frontend.yml` — CI job that runs the audit.
- `scripts/audit-with-allowlist.js` — the audit + allowlist enforcement script.
- `audit-allowlist.json` — reviewed exceptions.
- `.github/dependabot.yml` — automated security/dependency updates.
