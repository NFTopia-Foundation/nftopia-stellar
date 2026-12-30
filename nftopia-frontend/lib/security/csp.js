/**
 * Single source of truth for the CSP (#825).
 *
 * next.config.js's static `headers()` uses this with no nonce, as a
 * documented baseline (and what `__tests__/security-headers.test.ts`
 * inspects directly). `proxy.ts` calls it per-request with a fresh nonce and
 * sets the result as the actual response header, since a nonce can only be
 * generated per request, not at build/start time.
 *
 * App Router always streams RSC payloads through inline `<script>` tags, so
 * script-src needs either a blanket 'unsafe-inline' (which the security test
 * forbids) or a nonce; without one, the app never finishes bootstrapping in
 * any environment, dev or production.
 */
function buildCsp(nonce) {
  const scriptSrc = nonce
    ? `'self' 'nonce-${nonce}' 'unsafe-eval' https://*.posthog.com https://www.gstatic.com https://*.firebaseio.com`
    : `'self' 'unsafe-eval' https://*.posthog.com https://www.gstatic.com https://*.firebaseio.com`;
  const devConnect = process.env.NODE_ENV === "production" ? "" : "ws: http: ";

  return [
    `default-src 'self'`,
    `script-src ${scriptSrc}`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
    `img-src 'self' data: blob: https: https://*.ipfs.io https://ipfs.io https://arweave.net https://*.arweave.net`,
    `font-src 'self' https://fonts.gstatic.com data:`,
    `connect-src 'self' https: wss: ${devConnect}https://*.posthog.com https://horizon.stellar.org https://horizon-testnet.stellar.org https://soroban-testnet.stellar.org https://mainnet.sorobanrpc.com https://*.walletconnect.com wss://*.walletconnect.com`,
    `frame-src 'self' https://*.walletconnect.com https://albedo.link`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `object-src 'none'`,
  ].join("; ");
}

module.exports = { buildCsp };
