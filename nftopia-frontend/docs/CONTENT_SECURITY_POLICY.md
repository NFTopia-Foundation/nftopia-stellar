# Content-Security-Policy (#825)

Security headers are set in `next.config.js` → `headers()`.

## Enforced vs report-only

| Mode | Env |
|------|-----|
| Enforce (default) | unset / `CSP_REPORT_ONLY` not `true` |
| Report-Only | `CSP_REPORT_ONLY=true` |

Ship Report-Only first, watch reports, then enforce.

## Extending the policy

When adding a third-party service:

1. Identify the resource type (`script-src`, `connect-src`, `img-src`, `frame-src`).
2. Add the **minimal** host list (prefer exact hosts over `https:`).
3. Prefer nonces / hashes over `'unsafe-inline'` for scripts.
4. Re-run the header unit test and a smoke check of wallet connect + marketplace images.

## Related headers

- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy` (camera/mic/geo/payment disabled)
- `Strict-Transport-Security` (2 years, includeSubDomains, preload)
- `X-Frame-Options: DENY` / `frame-ancestors 'none'`
- `X-Content-Type-Options: nosniff`
