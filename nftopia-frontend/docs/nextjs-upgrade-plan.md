# Next.js 13 → 16 and React 18 → 19 upgrade

Tracking issue: #831

This document is the upgrade plan and the record of what changed. Read it if you
work on `nftopia-frontend`, review this upgrade, or need to know why the config
looks the way it does.

## Target versions

| Package | Before | After |
| --- | --- | --- |
| `next` | `^13.5.1` (13.5.11 installed) | `^16.5.3` |
| `react`, `react-dom` | `18.2.0` | `^19.2.4` (19.3 installed), same range as `nftopia-admin` |
| `@types/react`, `@types/react-dom` | 18.2 | 19 |
| `eslint-config-next` | 13.5.1 | 16 |
| `eslint` | 8.49 | 9 |

Next 16 needs Node 20.9 or later. CI already uses Node 20.

## How the upgrade was done

The upgrade went one major version at a time. At each step it ran the
`@next/codemod` transforms for that release and checked the type check, unit
tests and production build before moving on. Each step is its own commit, so
any step can be bisected or reverted.

1. **13 → 14** (React 18 kept). `themeColor` moved from `metadata` to the new
   `viewport` export (`metadata-to-viewport-export`).
2. **14 → 15 + React 19.** Ran `next-async-request-api`, `next-request-geo-ip`,
   `next-dynamic-access-named-export` and `app-dir-runtime-config-experimental-edge`,
   then fixed what they did not cover (details below).
3. **15 → 16.** Ran `middleware-to-proxy`, `next-lint-to-eslint-cli`,
   `remove-unstable-prefix` and `remove-experimental-ppr`, then moved the image
   and dev-server config over to the new defaults.

## Breaking changes that affect this app

### Async request APIs (Next 15)

`params`, `searchParams`, `cookies()`, `headers()` and `draftMode()` are now
Promises. Next 16 removed the temporary synchronous fallback.

- Server pages and `generateMetadata` now take `params: Promise<...>` and
  `await` it: `collection/[id]`, `marketplace/[nftId]`,
  `marketplace/auction/[auctionId]` and `creator/[usernameOrId]`.
- `app/[locale]/layout.tsx` is a Client Component, so it unwraps `params` with
  `React.use()`.
- `auth/layout.tsx` and `marketplace/layout.tsx` declared `params` without
  using it. The prop was removed.
- Client components that use `useParams()` / `useSearchParams()` are unchanged.
- No code calls `cookies()`, `headers()` or `draftMode()`.

### Caching defaults (Next 15)

- `fetch` is no longer cached by default. The server-rendered NFT, auction and
  collection pages query GraphQL through Apollo, which uses `fetch`. Under Next
  13 those requests could be served from the Data Cache. They now always reach
  the backend, which matches what the pages ask for with
  `fetchPolicy: "network-only"`.
- `creator/[usernameOrId]` sets `next: { revalidate: 120 }` explicitly, so it
  is still cached for 2 minutes.
- The client Router Cache no longer reuses dynamic page segments by default
  (`staleTimes.dynamic` is 0). Going back to a dynamic page fetches it again.
- There are no route handlers, so the change to uncached `GET` handlers does
  not apply.

### `next/dynamic` with `ssr: false` (Next 15)

This option is no longer allowed in Server Components. The root layout loaded
the telemetry provider this way. That call now lives in the client module
`app/TelemetryProviderLazy.tsx`, which the layout renders. Telemetry still
never runs on the server. The `ssr: false` calls in `app/[locale]/page.tsx`
were already in a Client Component and did not need to change.

### `next/image` config

- `images.domains` was replaced by `images.remotePatterns`. The `localhost`
  pattern leaves `protocol` and `port` open, which keeps the old `domains`
  behavior. `images.unsplash.com` is restricted to `https`.
- `images.qualities: [75, 85, 90]`: Next 16 only accepts `quality` values
  listed here. These are the values in `lib/constants/imageDefaults.ts`. If you
  add a new quality there, add it here too.
- `images.dangerouslyAllowLocalIP` is set to `true` outside production only.
  Next 16 refuses to optimize images served from loopback or private IPs (an
  SSRF hardening). Local development serves uploads from the backend on
  `localhost`. Production keeps the safe default.
- Other Next 16 image defaults that now apply: `minimumCacheTTL` is 4 hours
  (was 60 s), and `16` was removed from `imageSizes`.

### Middleware → proxy (Next 16)

`middleware.ts` was renamed to `proxy.ts`, and its exported function to
`proxy`. Nothing else changed: the locale redirect, the `NEXT_LOCALE` cookie
and the `matcher` are the same. `proxy` always runs on the Node.js runtime. The
old middleware did not use any Edge-only API, so this has no effect.

### Turbopack is the default bundler (Next 16)

`next dev` and `next build` now use Turbopack. `next-pwa` (and the optional
bundle analyzer) only work as webpack plugins, and Next refuses to build with
Turbopack while a custom `webpack` config is present. The `dev`, `build` and
`analyze` scripts therefore pass `--webpack`. This keeps the service worker
(`public/sw.js`) and the chunk names that `.size-limit.js` matches. See the
follow-ups for the move to Turbopack.

### Dev server origin check (Next 16)

The dev server now blocks dev resources (`/_next/*` chunks and HMR) for any
origin other than `localhost`. Playwright browses `127.0.0.1`, so the app
never hydrated in e2e: it stayed on "Loading NFTopia...". `127.0.0.1` is
now listed in `allowedDevOrigins`. This setting has no effect on production.

### React 19

- The global `JSX` namespace is gone. Use `React.JSX`.
- `useRef<T>(null)` now returns `RefObject<T | null>`. `lib/interfaces.ts` was
  updated to match.
- `ErrorInfo.componentStack` can be `null` or `undefined`.
- `act` moved from `react-dom/test-utils` to `react`. Two tests were updated.
- `valtio@1` (pulled in by `@walletconnect/modal`) pins
  `use-sync-external-store@1.2.0`, which only declares support for React up to
  18. An npm `overrides` entry moves it to `^1.5.0`, which supports React 19
  and has the same `shim` entry point.
- React 19 reports hydration mismatches more loudly. The app renders two
  nested `<html>` elements (`app/layout.tsx` and `app/[locale]/layout.tsx`),
  and React warns that their attributes differ. This existed before the
  upgrade, and only the warning is new. See the follow-ups.

## Plugin compatibility

| Plugin | Status |
| --- | --- |
| `next-pwa` 5.6 | Works with Next 16 on webpack (`--webpack`). It is unmaintained and has no Turbopack support. |
| `next-intl` 4.x | Peer range includes Next 16 and React 19. It is only used in `NFTDetailClient` and tests, and needed no change. |
| `@apollo/client` 3.14 | Peer range includes React 19. No change. |
| Other React libraries (Radix, lucide, framer-motion, lottie, react-hook-form, Testing Library) | All declare React 19 support. |

## Config changes in `next.config.js`

- Removed `swcMinify`: SWC minification is always on in Next 15+, and the
  option no longer exists.
- Removed `experimental.forceSwcTransforms`. It existed only because a
  Jest-only `babel.config.js` at the project root would otherwise switch Next
  to Babel. That Babel config now lives inline in `jest.config.js` (the
  `babel-jest` transform options), so Next never detects Babel and the flag is
  not needed.
- Added `outputFileTracingRoot: __dirname`. The repo root has its own
  `package-lock.json`, which made Next guess the wrong workspace root.
- Added `allowedDevOrigins` and the image settings described above.

## Linting

`next lint` was removed in Next 16, and `next build` no longer lints.
`npm run lint` now runs `eslint .` with ESLint 9 and the native flat configs in
`eslint-config-next` 16 (`core-web-vitals` and `typescript`).

The old `eslint.config.mjs` never worked: it called `eslint-config-next` as a
function and enabled `prettier/prettier` without the Prettier plugin
installed. The dead `eslintrc.json` (missing its leading dot) was deleted. The
team's rule choices were kept, except these:

- `no-undef` and the base `no-unused-vars` were removed, as typescript-eslint
  recommends for TypeScript. `@typescript-eslint/no-unused-vars` is still on.
- `parserOptions.project` was removed. No enabled rule needs type information.
- `prettier/prettier` was removed until Prettier is actually added.

Now that lint runs, it reports existing problems in the codebase: 367 errors
and 380 warnings at the time of the upgrade. Most are `no-explicit-any` (243),
`react-hooks/set-state-in-effect` (40) and `no-require-imports` (32). The
`react-hooks/*` rules are new in eslint-config-next 16. Lint is not a CI gate,
and fixing these is left to follow-up PRs. One finding is a real bug: a
conditional hook call in `components/ResponsiveDemo.tsx`.

## Verification

All checks were run locally on the final state. The Next 13 baseline was
measured on `main` before any change.

| Check (CI workflow) | Next 13 / React 18 | Next 16 / React 19 |
| --- | --- | --- |
| `tsc --noEmit` | pass | pass |
| Jest (`npm test`) | 103/103 suites, 589 tests pass | 103/103 suites, 589 tests pass |
| `npm run build` | pass | pass, same routes with the same static/dynamic split |
| `size-limit` | pass | pass after two framework budgets were raised (see below) |
| Playwright `auction-bid-flow` (dev server) | 4/4 | 4/4 against a production build. In dev mode on a low-memory machine, 3/4 (see below) |
| Lighthouse (`lhci autorun`) | budgets fail locally (see below) | budgets fail locally (see below) |

### Bundle size

Every page-level budget stayed the same or got smaller. Two framework budgets
in `.size-limit.js` were raised, each with a comment that explains why:

| Budget | Before (brotli) | After (brotli) | Limit |
| --- | --- | --- | --- |
| Framework & Next.js Runtime (react + react-dom chunk) | 41.4 kB | 60.4 kB | 55 → 70 kB |
| Global Polyfills (`<script noModule>`, legacy browsers only) | 28.0 kB | 35.2 kB | 35 → 40 kB |
| Total client JS | 1.16 MB | 1.17 MB | 1.35 MB (unchanged) |

React 19's `react-dom` client is larger than React 18's, and that accounts for
the framework increase. Modern browsers never download the polyfills chunk.

### Lighthouse

The Lighthouse budgets fail on the local test machine for **both** versions.
That machine had about 2 GB of free memory, and Total Blocking Time depends
heavily on CPU. Median of 3 desktop runs on each version, same machine, same
session:

| URL | Performance 13 → 16 | TBT (ms) 13 → 16 | SEO 13 → 16 | Accessibility |
| --- | --- | --- | --- | --- |
| `/en` | 0.83 → 0.69 | 202 → 393 | 1.00 → 1.00 | 0.98 → 0.98 |
| `/en/marketplace` | 0.69 → 0.81 | 353 → 242 | 1.00 → 1.00 | 0.92 → 0.92 |
| `/en/marketplace/1` | 0.74 → 0.68 | 310 → 408 | 0.66 → 0.92 | 1.00 → 1.00 |

Performance moves in both directions by more than the budgets allow, so these
local numbers cannot show whether the upgrade helps or hurts performance. The
Lighthouse workflow in CI is the reference. Accessibility is unchanged, and SEO
on the NFT detail page now passes its budget (0.92, budget 0.9; it was 0.66).

### E2E note

The e2e workflow runs against `next dev`. On a development machine with about
2 GB of free memory, the webpack dev server under Next 16 compiles on demand
more slowly than under Next 13. One test (the outbid alert) hit the 30 s
`page.goto` timeout when run straight after the bid test. It passes on its
own, and all 4 tests pass in 7 s against a production build. CI runners have
much more memory than that machine. The PR's e2e check is the reference
result.

## Behavior changes to be aware of

- Server-rendered NFT, auction and collection pages always fetch fresh data
  instead of possibly reusing the Data Cache.
- Browser back/forward to a dynamic page fetches it again instead of reusing
  the client cache.
- Optimized images are cached for 4 hours by default (was 60 s).
- In development, images from `localhost` are still optimized. In production,
  loopback and private-IP image sources are refused.

## Follow-ups

1. **Move to Turbopack.** Replace `next-pwa` with a maintained PWA solution
   that supports Turbopack (for example Serwist), move the custom worker in
   `worker/`, replace the webpack bundle analyzer with `next experimental-analyze`,
   then drop `--webpack`. Update `.size-limit.js` globs, because Turbopack names
   chunks differently.
2. **Single `<html>` root.** Make `app/[locale]/layout.tsx` the only layout
   that renders `<html>`/`<body>` (or turn it into a nested layout) to remove
   the hydration mismatch.
3. **Lint debt.** Work down the ESLint findings and then add `npm run lint` to
   the frontend workflow.
4. **Shared conventions with `nftopia-admin`.** Both apps are now on React 19,
   so shared packages can target a single React major.
