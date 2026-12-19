use crate::error::SettlementError;
use crate::storage::ttl::{
    extend_instance_ttl, PERSISTENT_TTL_EXTEND_TO_LEDGERS, PERSISTENT_TTL_THRESHOLD_LEDGERS,
};
use crate::types::{AuctionTransaction, Bid, DutchAuctionData};
use soroban_sdk::{contracttype, symbol_short, Address, Env, Symbol, Vec};

// Instance counter (#801): small, fixed-size, unlike the per-auction
// records below, so it stays in instance storage.
pub const NEXT_AUCTION_ID: Symbol = symbol_short!("next_auc");
pub const MAX_BIDS_PER_AUCTION: u32 = 100;

/// Most ids `AuctionStore::get_by_seller` keeps per address (#801) — see
/// the equivalent cap in `transaction_store`'s `MAX_INDEXED_SALES_PER_ADDRESS`
/// for the reasoning.
pub const MAX_INDEXED_AUCTIONS_PER_SELLER: u32 = 500;

/// Per-key persistent storage (#801): each auction, its bid list and its
/// Dutch-auction data live under their own keys instead of inside one
/// ever-growing `Map` value, so a new auction or bid no longer makes every
/// later call read and rewrite a bigger value. `SellerAuctionIds` is the
/// secondary index `get_by_seller` needs, scoped per address rather than
/// global and capped at [`MAX_INDEXED_AUCTIONS_PER_SELLER`].
///
/// # Migration note
///
/// This replaces the `Map<u64, AuctionTransaction>`, `Map<u64, Vec<Bid>>`
/// and `Map<u64, DutchAuctionData>` previously stored in instance storage
/// under the `auctions`/`auc_bids`/`dutch_auc` symbols. There is no
/// automatic migration: a contract upgrading from the old layout must
/// re-key any existing entries out of those `Map`s into `DataKey::Auction`/
/// `AuctionBids`/`DutchAuction` (and rebuild `SellerAuctionIds` from them)
/// before deploying this version, or those entries become unreachable
/// through this module even though the old `Map` values remain in instance
/// storage under their old keys until explicitly removed.
#[derive(Clone)]
#[contracttype]
pub(crate) enum DataKey {
    Auction(u64),
    AuctionBids(u64),
    DutchAuction(u64),
    SellerAuctionIds(Address),
}

/// Bumps a persistent entry's TTL — shared by every per-key read/write
/// below (#800/#801).
fn extend_persistent_ttl<K>(env: &Env, key: &K)
where
    K: soroban_sdk::IntoVal<Env, soroban_sdk::Val>,
{
    env.storage().persistent().extend_ttl(
        key,
        PERSISTENT_TTL_THRESHOLD_LEDGERS,
        PERSISTENT_TTL_EXTEND_TO_LEDGERS,
    );
}

/// Storage manager for auction transactions
pub struct AuctionStore;

impl AuctionStore {
    /// Get the next available auction ID
    pub fn next_id(env: &Env) -> u64 {
        let current_id: u64 = env.storage().instance().get(&NEXT_AUCTION_ID).unwrap_or(1);
        let next_id = current_id + 1;
        env.storage().instance().set(&NEXT_AUCTION_ID, &next_id);
        extend_instance_ttl(env);
        current_id
    }

    /// The highest auction id ever issued (0 if none yet).
    fn max_issued_id(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get::<_, u64>(&NEXT_AUCTION_ID)
            .unwrap_or(1)
            - 1
    }

    /// Store an auction transaction
    pub fn put(env: &Env, auction: &AuctionTransaction) -> Result<(), SettlementError> {
        let key = DataKey::Auction(auction.auction_id);
        if !env.storage().persistent().has(&key) {
            let index_key = DataKey::SellerAuctionIds(auction.seller.clone());
            let mut ids: Vec<u64> = env
                .storage()
                .persistent()
                .get(&index_key)
                .unwrap_or_else(|| Vec::new(env));
            if ids.len() >= MAX_INDEXED_AUCTIONS_PER_SELLER {
                ids.pop_front();
            }
            ids.push_back(auction.auction_id);
            env.storage().persistent().set(&index_key, &ids);
            extend_persistent_ttl(env, &index_key);
        }

        env.storage().persistent().set(&key, auction);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get an auction by ID
    pub fn get(env: &Env, auction_id: u64) -> Result<AuctionTransaction, SettlementError> {
        let key = DataKey::Auction(auction_id);
        let auction = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::AuctionNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(auction)
    }

    /// Update an auction
    pub fn update(env: &Env, auction: &AuctionTransaction) -> Result<(), SettlementError> {
        Self::put(env, auction)
    }

    /// Remove an auction
    pub fn remove(env: &Env, auction_id: u64) -> Result<(), SettlementError> {
        let key = DataKey::Auction(auction_id);
        if !env.storage().persistent().has(&key) {
            return Err(SettlementError::AuctionNotFound);
        }
        env.storage().persistent().remove(&key);
        Ok(())
    }

    /// Get all active auctions
    pub fn get_active(env: &Env) -> Vec<AuctionTransaction> {
        let max_id = Self::max_issued_id(env);
        let current_time = env.ledger().timestamp();

        let mut result = Vec::new(env);
        for id in 1..=max_id {
            let key = DataKey::Auction(id);
            if let Some(auction) = env
                .storage()
                .persistent()
                .get::<_, AuctionTransaction>(&key)
            {
                if auction.end_time > current_time
                    && auction.state == crate::types::TransactionState::Pending
                {
                    extend_persistent_ttl(env, &key);
                    result.push_back(auction);
                }
            }
        }
        result
    }

    /// Get auctions by seller
    pub fn get_by_seller(env: &Env, seller: &Address) -> Vec<AuctionTransaction> {
        let index_key = DataKey::SellerAuctionIds(seller.clone());
        let ids: Vec<u64> = env
            .storage()
            .persistent()
            .get(&index_key)
            .unwrap_or_else(|| Vec::new(env));
        if env.storage().persistent().has(&index_key) {
            extend_persistent_ttl(env, &index_key);
        }

        let mut result = Vec::new(env);
        for id in ids.iter() {
            let key = DataKey::Auction(id);
            if let Some(auction) = env.storage().persistent().get(&key) {
                result.push_back(auction);
            }
        }
        result
    }

    /// Add a bid to an auction
    pub fn add_bid(env: &Env, auction_id: u64, bid: &Bid) -> Result<(), SettlementError> {
        let key = DataKey::AuctionBids(auction_id);
        let mut auction_bids: Vec<Bid> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        if auction_bids.len() >= MAX_BIDS_PER_AUCTION {
            return Err(SettlementError::InvalidState);
        }
        auction_bids.push_back(bid.clone());

        env.storage().persistent().set(&key, &auction_bids);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get all bids for an auction
    pub fn get_bids(env: &Env, auction_id: u64) -> Vec<Bid> {
        let key = DataKey::AuctionBids(auction_id);
        let bids = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        if env.storage().persistent().has(&key) {
            extend_persistent_ttl(env, &key);
        }
        bids
    }

    /// Mark a bid as refunded (checks-effects-interactions guard)
    pub fn mark_bid_refunded(
        env: &Env,
        auction_id: u64,
        bidder: &Address,
    ) -> Result<(), SettlementError> {
        let key = DataKey::AuctionBids(auction_id);
        let mut auction_bids: Vec<Bid> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));
        let mut found = false;
        for i in 0..auction_bids.len() {
            if let Some(mut bid) = auction_bids.get(i) {
                if bid.bidder == *bidder {
                    if bid.refunded {
                        return Err(SettlementError::InvalidState);
                    }
                    bid.refunded = true;
                    auction_bids.set(i, bid);
                    found = true;
                    break;
                }
            }
        }
        if !found {
            return Err(SettlementError::NotFound);
        }
        env.storage().persistent().set(&key, &auction_bids);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Update a bid in an auction (for committed bids)
    pub fn update_bid(
        env: &Env,
        auction_id: u64,
        bidder: &Address,
        new_bid: &Bid,
    ) -> Result<(), SettlementError> {
        let key = DataKey::AuctionBids(auction_id);
        let mut auction_bids: Vec<Bid> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env));

        // Find and update the bid
        let mut found = false;
        for i in 0..auction_bids.len() {
            if let Some(existing_bid) = auction_bids.get(i) {
                if existing_bid.bidder == *bidder {
                    auction_bids.set(i, new_bid.clone());
                    found = true;
                    break;
                }
            }
        }

        if !found {
            return Err(SettlementError::NotFound);
        }

        env.storage().persistent().set(&key, &auction_bids);
        extend_persistent_ttl(env, &key);
        Ok(())
    }
}

/// Storage manager for Dutch auction data
pub struct DutchAuctionStore;

impl DutchAuctionStore {
    /// Store Dutch auction data
    pub fn put(env: &Env, auction_id: u64, data: &DutchAuctionData) -> Result<(), SettlementError> {
        let key = DataKey::DutchAuction(auction_id);
        env.storage().persistent().set(&key, data);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get Dutch auction data
    pub fn get(env: &Env, auction_id: u64) -> Result<DutchAuctionData, SettlementError> {
        let key = DataKey::DutchAuction(auction_id);
        let data = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::AuctionNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(data)
    }

    /// Update Dutch auction data
    pub fn update(
        env: &Env,
        auction_id: u64,
        data: &DutchAuctionData,
    ) -> Result<(), SettlementError> {
        Self::put(env, auction_id, data)
    }

    /// Remove Dutch auction data
    pub fn remove(env: &Env, auction_id: u64) -> Result<(), SettlementError> {
        let key = DataKey::DutchAuction(auction_id);
        if !env.storage().persistent().has(&key) {
            return Err(SettlementError::AuctionNotFound);
        }
        env.storage().persistent().remove(&key);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{AuctionStore, MAX_INDEXED_AUCTIONS_PER_SELLER};
    use crate::settlement_core::MarketplaceSettlement;
    use crate::types::{Asset, AuctionTransaction, RoyaltyDistribution, TransactionState};
    use soroban_sdk::{
        testutils::{storage::Instance as _, Address as _},
        Address, Env, Map, Vec,
    };

    fn sample_auction(env: &Env, seller: &Address, id: u64) -> AuctionTransaction {
        AuctionTransaction {
            auction_id: id,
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
            bids: Vec::new(env),
            extension_window: 0,
            currency: Asset::NativeXLM,
            royalty_info: RoyaltyDistribution {
                creator_address: seller.clone(),
                creator_percentage: 0,
                seller_address: seller.clone(),
                seller_percentage: 10_000,
                platform_address: seller.clone(),
                platform_percentage: 0,
                total_amount: 100,
                amounts: Map::new(env),
            },
            platform_fee: 0,
        }
    }

    #[test]
    fn instance_storage_stays_constant_size_as_auctions_grow() {
        let instance_entries_after = |count: u64| -> u32 {
            let env = Env::default();
            env.cost_estimate().budget().reset_unlimited();
            let contract = env.register(MarketplaceSettlement, ());
            let seller = Address::generate(&env);

            env.as_contract(&contract, || {
                for _ in 0..count {
                    let id = AuctionStore::next_id(&env);
                    AuctionStore::put(&env, &sample_auction(&env, &seller, id)).unwrap();
                }
                env.storage().instance().all().len()
            })
        };

        let after_few = instance_entries_after(3);
        let after_many = instance_entries_after(200);
        assert_eq!(
            after_few, after_many,
            "instance storage must not grow with the number of auctions"
        );
    }

    #[test]
    fn get_active_returns_only_pending_unexpired_auctions() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);

        env.as_contract(&contract, || {
            let active_id = AuctionStore::next_id(&env);
            AuctionStore::put(&env, &sample_auction(&env, &seller, active_id)).unwrap();

            let expired_id = AuctionStore::next_id(&env);
            let mut expired = sample_auction(&env, &seller, expired_id);
            expired.end_time = 0;
            AuctionStore::put(&env, &expired).unwrap();

            let resolved_id = AuctionStore::next_id(&env);
            let mut resolved = sample_auction(&env, &seller, resolved_id);
            resolved.state = TransactionState::Resolved;
            AuctionStore::put(&env, &resolved).unwrap();

            let active = AuctionStore::get_active(&env);
            assert_eq!(active.len(), 1);
            assert_eq!(active.get_unchecked(0).auction_id, active_id);
        });
    }

    #[test]
    fn get_by_seller_drops_the_oldest_id_once_the_index_cap_is_reached() {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);

        env.as_contract(&contract, || {
            let mut first_id = None;
            for _ in 0..(MAX_INDEXED_AUCTIONS_PER_SELLER + 1) {
                let id = AuctionStore::next_id(&env);
                if first_id.is_none() {
                    first_id = Some(id);
                }
                AuctionStore::put(&env, &sample_auction(&env, &seller, id)).unwrap();
            }

            let by_seller = AuctionStore::get_by_seller(&env, &seller);
            assert_eq!(by_seller.len(), MAX_INDEXED_AUCTIONS_PER_SELLER);
            for auction in by_seller.iter() {
                assert_ne!(auction.auction_id, first_id.unwrap());
            }

            // The dropped-from-the-index auction is still directly readable.
            assert!(AuctionStore::get(&env, first_id.unwrap()).is_ok());
        });
    }

    #[test]
    fn removed_auction_disappears_from_get() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);

        env.as_contract(&contract, || {
            let id = AuctionStore::next_id(&env);
            AuctionStore::put(&env, &sample_auction(&env, &seller, id)).unwrap();
            assert!(AuctionStore::get(&env, id).is_ok());

            AuctionStore::remove(&env, id).unwrap();
            assert!(AuctionStore::get(&env, id).is_err());
            assert!(AuctionStore::remove(&env, id).is_err());
        });
    }
}
