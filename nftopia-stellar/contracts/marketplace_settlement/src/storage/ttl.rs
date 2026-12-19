//! Centralized storage TTL extension policy (#800).
//!
//! On Soroban, an instance or persistent entry whose TTL lapses is archived
//! and must be restored (at a cost, and only by whoever still has the entry's
//! pre-archival state) before it can be read again. Before this module
//! existed, none of this contract's `storage/*.rs` modules ever called
//! `extend_ttl`, so a long-running auction, an open dispute or an escrowed
//! sale that went untouched for a while risked becoming unreadable. Every
//! storage module now bumps its own TTL here on every entrypoint that reads
//! or writes it, instead of hand-rolling threshold/extend-to numbers per call
//! site (`transaction_contract`'s `tx_storage.rs` /
//! `storage/operation_store.rs` established this pattern first).
//!
//! # Picking the numbers
//!
//! [`MAINNET_MAX_ENTRY_TTL_LEDGERS`] is the network's hard ceiling on any
//! entry's lifetime (`maxEntryTTL`, ≈ 30 days at Pubnet's ~6s average ledger
//! close time). Both the contract's instance storage bucket (now holding
//! only small counters/config — `auction_store`, `dispute_store`,
//! `transaction_store` and `blocklist_store` moved their per-entry data to
//! per-key persistent storage in #801) and every individual persistent
//! entry (auctions, disputes, sales, trades, bundles, blocklist records,
//! `allowlist_store`'s allow/deny records, and each module's own secondary
//! indexes) are extended to that ceiling: an open auction or dispute must
//! never expire out from under the parties waiting on it, and the rent
//! cost of doing so is small next to the value an escrowed sale or an
//! unresolved dispute represents.
//!
//! Each threshold equals its own extend-to target rather than a smaller
//! "renew only when close to expiring" value. With `threshold == extend_to`,
//! every call to the host's `extend_ttl(key_or_none, threshold, extend_to)`
//! leaves the entry with *at least* `extend_to` ledgers remaining regardless
//! of which of its two branches the host takes (bump it up to the target, or
//! leave it alone because it already had at least that much) — the same
//! soundness argument `transaction_contract::dependency_resolver` uses for
//! its own TTL bumps.

use soroban_sdk::Env;

/// Hard ceiling the network places on any entry's lifetime (`maxEntryTTL`,
/// ≈ 30 days at Pubnet's ~6s average ledger close time).
pub const MAINNET_MAX_ENTRY_TTL_LEDGERS: u32 = 518_400;

/// Threshold and extend-to target for the contract's single instance
/// storage bucket, which (since #801) holds only small counters/config:
/// each module's own `next_*_id` counter, plus whatever `settlement_core`
/// and the other top-level files keep there directly. Call
/// [`extend_instance_ttl`] from every state-changing entrypoint that
/// touches one of those counters — one bump protects the whole bucket at
/// once.
pub const INSTANCE_TTL_THRESHOLD_LEDGERS: u32 = MAINNET_MAX_ENTRY_TTL_LEDGERS;
pub const INSTANCE_TTL_EXTEND_TO_LEDGERS: u32 = MAINNET_MAX_ENTRY_TTL_LEDGERS;

/// Threshold and extend-to target for individual persistent entries —
/// every auction/dispute/sale/trade/bundle/blocklist record and secondary
/// index (`auction_store`, `dispute_store`, `transaction_store`,
/// `blocklist_store`, since #801) plus `allowlist_store`'s per-address
/// allow/deny records. Pass these to
/// `env.storage().persistent().extend_ttl(key, threshold, extend_to)` on
/// every read and write of one of those entries.
pub const PERSISTENT_TTL_THRESHOLD_LEDGERS: u32 = MAINNET_MAX_ENTRY_TTL_LEDGERS;
pub const PERSISTENT_TTL_EXTEND_TO_LEDGERS: u32 = MAINNET_MAX_ENTRY_TTL_LEDGERS;

/// Bump the whole contract instance's TTL to [`INSTANCE_TTL_EXTEND_TO_LEDGERS`].
///
/// Call this from every state-changing entrypoint that touches a counter
/// kept in instance storage (e.g. each module's own `next_*_id`) — they
/// all share the single instance storage bucket, so one bump protects the
/// whole bucket at once.
pub fn extend_instance_ttl(env: &Env) {
    env.storage().instance().extend_ttl(
        INSTANCE_TTL_THRESHOLD_LEDGERS,
        INSTANCE_TTL_EXTEND_TO_LEDGERS,
    );
}

#[cfg(test)]
mod tests {
    use crate::settlement_core::MarketplaceSettlement;
    use crate::storage::allowlist_store::AllowlistStore;
    use crate::storage::auction_store::AuctionStore;
    use crate::storage::dispute_store::DisputeStore;
    use crate::storage::transaction_store::SaleTransactionStore;
    use crate::types::{
        Asset, AuctionTransaction, Dispute, RoyaltyDistribution, SaleTransaction, TransactionState,
    };
    use soroban_sdk::{
        testutils::{storage::Persistent as _, Address as _, Ledger as _},
        Address, Bytes, Env, Map, Vec,
    };

    /// Ledgers a *freshly written* entry is guaranteed to live without any
    /// `extend_ttl` call (the network's `minPersistentEntryTTL`). Advancing
    /// past this, but still inside what our policy grants, is what proves
    /// the TTL bump — not luck — is what kept the entry alive.
    const PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS: u32 = 50_000;

    fn royalties(env: &Env, account: &Address) -> RoyaltyDistribution {
        RoyaltyDistribution {
            creator_address: account.clone(),
            creator_percentage: 0,
            seller_address: account.clone(),
            seller_percentage: 10_000,
            platform_address: account.clone(),
            platform_percentage: 0,
            total_amount: 100,
            amounts: Map::new(env),
        }
    }

    fn advance_ledger_past_default_ttl(env: &Env) {
        env.ledger().with_mut(|li| {
            li.sequence_number += PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS;
        });
    }

    #[test]
    fn auction_persistent_entry_survives_past_default_ttl() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);

        let auction_id = env.as_contract(&contract, || {
            let auction = AuctionTransaction {
                auction_id: AuctionStore::next_id(&env),
                seller: seller.clone(),
                nft_address: seller.clone(),
                token_id: 1,
                starting_price: 100,
                reserve_price: 100,
                highest_bid: 0,
                highest_bidder: None,
                bid_increment: 10,
                start_time: 0,
                end_time: 1_000_000,
                state: TransactionState::Pending,
                bids: Vec::new(&env),
                extension_window: 0,
                currency: Asset::NativeXLM,
                royalty_info: royalties(&env, &seller),
                platform_fee: 0,
            };
            AuctionStore::put(&env, &auction).unwrap();
            auction.auction_id
        });

        advance_ledger_past_default_ttl(&env);

        env.as_contract(&contract, || {
            let auction = AuctionStore::get(&env, auction_id).unwrap();
            assert_eq!(auction.auction_id, auction_id);
            let key = crate::storage::auction_store::DataKey::Auction(auction_id);
            assert!(
                env.storage().persistent().get_ttl(&key) >= PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS,
                "persistent TTL should still cover the full policy window, not just the network minimum"
            );
        });
    }

    #[test]
    fn dispute_persistent_entry_survives_past_default_ttl() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let initiator = Address::generate(&env);

        let dispute_id = env.as_contract(&contract, || {
            let dispute = Dispute {
                dispute_id: DisputeStore::next_id(&env),
                transaction_id: 1,
                auction_id: None,
                initiator: initiator.clone(),
                reason: Bytes::from_slice(&env, b"item not as described"),
                evidence_uri: None,
                arbitrators: Vec::new(&env),
                votes: Map::new(&env),
                required_votes: 1,
                created_at: 0,
                resolved_at: 0,
                resolution: 0,
                settled_at: 0,
            };
            DisputeStore::put(&env, &dispute).unwrap();
            dispute.dispute_id
        });

        advance_ledger_past_default_ttl(&env);

        env.as_contract(&contract, || {
            let dispute = DisputeStore::get(&env, dispute_id).unwrap();
            assert_eq!(dispute.dispute_id, dispute_id);
            assert_eq!(dispute.resolved_at, 0);
            let key = crate::storage::dispute_store::DataKey::Dispute(dispute_id);
            assert!(env.storage().persistent().get_ttl(&key) >= PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS);
        });
    }

    #[test]
    fn escrowed_sale_persistent_entry_survives_past_default_ttl() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let account = Address::generate(&env);

        let transaction_id = env.as_contract(&contract, || {
            let sale = SaleTransaction {
                transaction_id: SaleTransactionStore::next_id(&env),
                seller: account.clone(),
                buyer: None,
                nft_address: account.clone(),
                token_id: 1,
                price: 100,
                currency: Asset::NativeXLM,
                state: TransactionState::Funded,
                created_at: 0,
                expires_at: 1_000_000,
                escrow_address: account.clone(),
                royalty_info: royalties(&env, &account),
                platform_fee: 0,
            };
            SaleTransactionStore::put(&env, &sale).unwrap();
            sale.transaction_id
        });

        advance_ledger_past_default_ttl(&env);

        env.as_contract(&contract, || {
            let sale = SaleTransactionStore::get(&env, transaction_id).unwrap();
            assert_eq!(sale.transaction_id, transaction_id);
            assert_eq!(sale.state, TransactionState::Funded);
            let key = crate::storage::transaction_store::DataKey::Sale(transaction_id);
            assert!(env.storage().persistent().get_ttl(&key) >= PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS);
        });
    }

    #[test]
    fn allowlist_persistent_entry_survives_past_default_ttl() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let token = Address::generate(&env);

        env.as_contract(&contract, || {
            AllowlistStore::set_token_allowed(&env, &token, true);
        });

        advance_ledger_past_default_ttl(&env);

        env.as_contract(&contract, || {
            assert!(AllowlistStore::is_token_allowed(&env, &token));
            let key = crate::storage::allowlist_store::AllowlistKey::Token(token.clone());
            assert!(env.storage().persistent().get_ttl(&key) >= PAST_DEFAULT_MIN_ENTRY_TTL_LEDGERS);
        });
    }
}
