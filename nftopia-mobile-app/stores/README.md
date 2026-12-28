# Mobile store data scope

Store data is classified by whether it belongs to a signed-in account or to the device. Account-scoped data must be removed both from memory and persistence on explicit logout and forced session expiry. The coordinator is `resetUserStores()`.

## Account-scoped — reset on logout

| Store | Persisted key | Data cleared |
| --- | --- | --- |
| Auth | `auth-storage` | User/session profile; tokens are removed separately by `tokenStorage` |
| Creator dashboard | `creator-storage` | Stats, NFTs, collections, activity, earnings, transactions |
| Search | `search-storage` | Recent searches and transient query/results/filters |
| Auctions | `auction-storage` | Watched auctions and transient auction state |
| Address book | `address-book-storage` | Saved contacts and recent recipients |
| Offline queue/cache | `offline-storage` | Queued writes and account-derived cache |
| Notifications | `notification-storage` | Notifications, unread count, and server-owned notification preferences |
| Assistant | `assistant-storage` | Chat history, session, usage, and streaming state |
| Favorites | `favorites-storage` | Favorite NFTs/collections, watchlist, and recent searches |
| Recently viewed | `recently-viewed-storage` | Per-account viewing history |
| Social | in-memory only | Follow state, counts, mutual followers, and activity |

Offline queue generations are invalidated during reset. A queued item is checked again after the lazy API import and before dispatch, so a pending replay cannot begin under a subsequent account.

## Device-scoped — preserved on logout

- `preferences-storage`: language, theme, currency, and accessibility settings are local device preferences. App-lock enablement and timeout are also device-scoped and retained in `auth-storage` alongside the cleared session profile.
- `wallet-storage`: imported wallet keys and backup reminders belong to the device wallet vault, not the current app session. Logout disconnects the active wallet and clears balances, but intentionally preserves keys so the owner can reconnect. Tokens remain separate in `tokenStorage` and are always cleared.
- `marketplace-filters-storage`: marketplace category/sort/price choices are device-level display preferences, not account data.
- Image caches are managed by the platform image/cache layer, not by a user-persisted Zustand store; logout does not wipe the shared cache.

When adding a persisted store, classify it here and include it in `resetUserStores()` if its data is account-scoped. Avoid storing account-specific data in a device-scoped store unless it is keyed and validated by account identity.
