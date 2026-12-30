/**
 * Single accessor for auth tokens (#824).
 *
 * Access token: in-memory only (module scope). Never written to web storage.
 * Refresh token: HttpOnly cookie set by the backend; the browser sends it with
 * `credentials: "include"`. This module never reads refresh from storage.
 *
 * Legacy `localStorage` / `sessionStorage` keys are cleared once on load.
 */

const LEGACY_KEYS = [
  "access_token",
  "refresh_token",
  "auth_token",
] as const;

let memoryAccessToken: string | null = null;
let migrated = false;

/** One-time clear of legacy token keys from web storage. */
export function clearLegacyTokenStorage(): void {
  if (typeof window === "undefined" || migrated) return;
  migrated = true;
  try {
    for (const key of LEGACY_KEYS) {
      window.localStorage.removeItem(key);
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore quota / privacy mode errors
  }
}

export function setAccessToken(token: string | null): void {
  clearLegacyTokenStorage();
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  clearLegacyTokenStorage();
  return memoryAccessToken;
}

export function clearTokens(): void {
  memoryAccessToken = null;
  clearLegacyTokenStorage();
}

/** @deprecated Use getAccessToken — single key name. */
export function getAuthToken(): string | null {
  return getAccessToken();
}
