/**
 * Clears all account-scoped stores on logout/session expiry. Imports stay lazy
 * so authStore does not eagerly load the assistant's auth-dependent services.
 */
export async function resetUserStores(): Promise<void> {
  const resetters = [
    async () => (await import('./creatorStore')).useCreatorStore.getState().resetForLogout(),
    async () => (await import('./searchStore')).useSearchStore.getState().resetForLogout(),
    async () => (await import('./auctionStore')).useAuctionStore.getState().resetForLogout(),
    async () => (await import('./addressBookStore')).useAddressBookStore.getState().resetForLogout(),
    async () => (await import('./offlineStore')).useOfflineStore.getState().resetForLogout(),
    async () => (await import('./notificationStore')).useNotificationStore.getState().resetForLogout(),
    async () => (await import('./assistantStore')).useAssistantStore.getState().resetForLogout(),
    async () => (await import('./favoritesStore')).useFavoritesStore.getState().resetForLogout(),
    async () => (await import('./recentlyViewedStore')).useRecentlyViewedStore.getState().resetForLogout(),
    async () => (await import('./socialStore')).useSocialStore.getState().resetForLogout(),
  ];

  const results = await Promise.allSettled(resetters.map((reset) => reset()));
  results.forEach((result) => {
    if (result.status === 'rejected') {
      console.error('[Auth] Failed to reset a user-scoped store:', result.reason);
    }
  });
}
