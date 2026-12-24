// @ts-check
/**
 * Remote hosts that next/image may optimize.
 *
 * This file is CommonJS so that next.config.js (which builds
 * `images.remotePatterns` from it) and client code (`canOptimizeImage`, used
 * by components/image/RemoteImage.tsx) share one list and cannot drift.
 *
 * NFT media is served through the IPFS and Arweave gateways that the backend
 * uses (nftopia-backend IPFS_GATEWAY_URL / ARWEAVE_GATEWAY_URL; defaults in
 * nftopia-backend/src/storage/storage.constants.ts). If a deployment uses
 * other gateways or an avatar/CDN host, set the NEXT_PUBLIC_* variables
 * below at build time.
 */

const DEFAULT_IPFS_GATEWAY_URL = "https://ipfs.io/ipfs";
const DEFAULT_ARWEAVE_GATEWAY_URL = "https://arweave.net";

/**
 * @typedef {{ protocol?: "http" | "https", hostname: string, port?: string, pathname?: string }} RemotePattern
 */

/**
 * Turn a base URL such as "https://ipfs.io/ipfs" into a pattern that allows
 * everything under it.
 * @param {string | undefined} url
 * @returns {RemotePattern | null}
 */
function patternFromBaseUrl(url) {
  if (!url) return null;
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const basePath = parsed.pathname.replace(/\/+$/, "");
  /** @type {RemotePattern} */
  const pattern = {
    protocol: parsed.protocol === "https:" ? "https" : "http",
    hostname: parsed.hostname,
    pathname: `${basePath}/**`,
  };
  if (parsed.port) pattern.port = parsed.port;
  return pattern;
}

/** @returns {RemotePattern[]} */
function getRemoteImagePatterns() {
  // Literal process.env.NEXT_PUBLIC_* reads so Next inlines them in the
  // client bundle as well as reading them in next.config.js.
  const ipfs = process.env.NEXT_PUBLIC_IPFS_GATEWAY_URL || DEFAULT_IPFS_GATEWAY_URL;
  const arweave = process.env.NEXT_PUBLIC_ARWEAVE_GATEWAY_URL || DEFAULT_ARWEAVE_GATEWAY_URL;
  const extra = (process.env.NEXT_PUBLIC_IMAGE_REMOTE_HOSTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  /** @type {RemotePattern[]} */
  const patterns = [
    // Local backend uploads. Next 16 only optimizes loopback hosts when
    // images.dangerouslyAllowLocalIP is set (development only).
    { hostname: "localhost" },
    { protocol: "https", hostname: "images.unsplash.com" },
  ];

  for (const url of [ipfs, arweave, ...extra]) {
    const pattern = patternFromBaseUrl(url);
    if (pattern) patterns.push(pattern);
  }

  // arweave.net redirects transaction URLs to per-transaction sandbox
  // subdomains (<hash>.arweave.net), so allow those too.
  const arweavePattern = patternFromBaseUrl(arweave);
  if (arweavePattern) {
    patterns.push({ protocol: arweavePattern.protocol, hostname: `**.${arweavePattern.hostname}` });
  }

  return patterns;
}

/**
 * Glob match in the style next/image uses for remotePatterns:
 * `**` matches anything (including "/"), `*` matches one path segment or
 * one hostname label.
 * @param {string} glob
 * @param {string} value
 * @param {string} separator
 */
function globMatch(glob, value, separator) {
  const sep = separator === "." ? "\\." : "/";
  const source = glob
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((s) => s.replace(/[.+?^${}()|[\]\\/]/g, "\\$&"))
        .join(`[^${sep}]*`),
    )
    .join(".*");
  return new RegExp(`^${source}$`).test(value);
}

/**
 * @param {RemotePattern} pattern
 * @param {URL} url
 */
function matchesPattern(pattern, url) {
  if (pattern.protocol && `${pattern.protocol}:` !== url.protocol) return false;
  if (pattern.port !== undefined && pattern.port !== url.port) return false;
  if (!globMatch(pattern.hostname, url.hostname, ".")) return false;
  return globMatch(pattern.pathname ?? "**", url.pathname, "/");
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Whether next/image can send `src` through its optimizer. Relative paths
 * can; data:/blob: URLs and remote hosts outside the allow-list cannot and
 * should be rendered with `unoptimized`.
 * @param {string | null | undefined} src
 */
function canOptimizeImage(src) {
  if (!src) return false;
  if (src.startsWith("/") && !src.startsWith("//")) return true;
  let url;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (process.env.NODE_ENV === "production" && LOOPBACK_HOSTS.has(url.hostname)) return false;
  return getRemoteImagePatterns().some((pattern) => matchesPattern(pattern, url));
}

module.exports = { getRemoteImagePatterns, canOptimizeImage };
