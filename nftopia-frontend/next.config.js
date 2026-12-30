const { getRemoteImagePatterns } = require('./lib/images/remote-image-hosts');

const withPWA = require('next-pwa')({
  dest: 'public',
  register: true,
  skipWaiting: true,
  disable: process.env.NODE_ENV === 'development',
  runtimeCaching: [
    {
      urlPattern: /^https:\/\/fonts\.(gstatic|googleapis)\.com\/.*/i,
      handler: 'CacheFirst',
      options: {
        cacheName: 'google-fonts',
        expiration: {
          maxEntries: 4,
          maxAgeSeconds: 365 * 24 * 60 * 60 // 1 year
        }
      }
    },
    {
      urlPattern: /\.(png|jpg|jpeg|svg|gif|webp|ico)$/i,
      handler: 'StaleWhileRevalidate',
      options: {
        cacheName: 'static-images',
        expiration: {
          maxEntries: 64,
          maxAgeSeconds: 24 * 60 * 60 // 24 hours
        }
      }
    },
    {
      urlPattern: /\/api\/nft\/.*/i,
      handler: 'NetworkFirst',
      options: {
        cacheName: 'nft-api',
        expiration: {
          maxEntries: 32,
          maxAgeSeconds: 60 * 60 // 1 hour
        },
        networkTimeoutSeconds: 10
      }
    },
    {
      urlPattern: /\/api\/.*/i,
      handler: 'NetworkFirst',
      options: {
        cacheName: 'api-cache',
        expiration: {
          maxEntries: 16,
          maxAgeSeconds: 5 * 60 // 5 minutes
        },
        networkTimeoutSeconds: 10
      }
    }
  ]
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The monorepo root has its own package-lock.json, which makes Next guess
  // the wrong workspace root for output file tracing. Pin it to this app.
  outputFileTracingRoot: __dirname,
  // Next 16's dev server blocks dev resources (/_next/* chunks, HMR) for any
  // origin other than localhost. The Playwright e2e suite (playwright.config.ts)
  // browses 127.0.0.1, so allow it; this has no effect on production builds.
  allowedDevOrigins: ["127.0.0.1"],
  // `swcMinify` was removed: SWC minification is always on since Next 15.
  // `experimental.forceSwcTransforms` was removed: it only existed to keep
  // Next on SWC while a Jest-only babel.config.js sat at the project root.
  // That Babel config now lives inline in jest.config.js, so Next never
  // detects Babel. See docs/nextjs-upgrade-plan.md.
  images: {
    // localhost, Unsplash, and the IPFS/Arweave gateways NFT media is served
    // from. The list lives in lib/images/remote-image-hosts.js so that
    // components/image/RemoteImage.tsx can tell which URLs the optimizer
    // accepts; set NEXT_PUBLIC_IPFS_GATEWAY_URL, NEXT_PUBLIC_ARWEAVE_GATEWAY_URL
    // or NEXT_PUBLIC_IMAGE_REMOTE_HOSTS at build time to change it.
    remotePatterns: getRemoteImagePatterns(),
    // Every `quality` value passed to next/image must be listed here
    // (Next 16 rejects others). Keep in sync with lib/constants/imageDefaults.ts.
    qualities: [75, 85, 90],
    // Next 16 refuses to optimize images served from loopback/private IPs
    // (SSRF hardening). Local development serves uploads from the backend on
    // localhost, so allow it outside production only.
    dangerouslyAllowLocalIP: process.env.NODE_ENV !== "production",
  },
  async headers() {
    // #825: CSP + complementary security headers.
    // Set CSP_REPORT_ONLY=true to ship Report-Only while tuning violations.
    const reportOnly = process.env.CSP_REPORT_ONLY === "true";
    const cspValue = `default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://*.posthog.com https://www.gstatic.com https://*.firebaseio.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https: https://*.ipfs.io https://ipfs.io https://arweave.net https://*.arweave.net; font-src 'self' https://fonts.gstatic.com data:; connect-src 'self' https: wss: ${process.env.NODE_ENV === "production" ? "" : "ws: http: "}https://*.posthog.com https://horizon.stellar.org https://horizon-testnet.stellar.org https://soroban-testnet.stellar.org https://mainnet.sorobanrpc.com https://*.walletconnect.com wss://*.walletconnect.com; frame-src 'self' https://*.walletconnect.com https://albedo.link; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`;
    const cspHeader = reportOnly
      ? "Content-Security-Policy-Report-Only"
      : "Content-Security-Policy";

    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          { key: cspHeader, value: cspValue },
        ],
      },
    ];
  },
  webpack: (config, { isServer }) => {
    if (process.env.ANALYZE === "true" && !isServer) {
      const { BundleAnalyzerPlugin } = require("webpack-bundle-analyzer");
      config.plugins.push(
        new BundleAnalyzerPlugin({
          analyzerMode: "static",
          reportFilename: "./analyze/client.html",
          openAnalyzer: false,
        })
      );
    }
    return config;
  },
};

module.exports = withPWA(nextConfig);
