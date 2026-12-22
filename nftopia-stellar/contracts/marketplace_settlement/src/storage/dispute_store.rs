use crate::error::SettlementError;
use crate::storage::ttl::{
    extend_instance_ttl, PERSISTENT_TTL_EXTEND_TO_LEDGERS, PERSISTENT_TTL_THRESHOLD_LEDGERS,
};
use crate::types::Dispute;
use soroban_sdk::{contracttype, symbol_short, Address, Env, Symbol, Vec};

// Instance counter (#801): small, fixed-size, unlike the per-dispute
// records below, so it stays in instance storage.
pub const NEXT_DISPUTE_ID: Symbol = symbol_short!("next_disp");

/// Most ids each secondary index below keeps (#801) — see the equivalent
/// cap in `transaction_store`'s `MAX_INDEXED_SALES_PER_ADDRESS` for the
/// reasoning. In practice `TransactionDisputeIds`/`AuctionDisputeIds` never
/// approach this: `dispute_resolution.rs` only ever creates one dispute per
/// transaction/auction (enforced by `exists_for_transaction`/
/// `exists_for_auction` before creating), so this cap mainly protects
/// `InitiatorDisputeIds` against a single address raising unbounded
/// disputes across many different transactions.
pub const MAX_INDEXED_DISPUTES_PER_KEY: u32 = 500;

/// Per-key persistent storage (#801): each dispute lives under its own key
/// instead of inside one ever-growing `Map` value, so a new dispute no
/// longer makes every later call read and rewrite a bigger value. The
/// `*DisputeIds` keys are the secondary indexes `get_by_transaction`/
/// `get_by_auction`/`get_by_initiator` need, each scoped to one
/// transaction/auction/initiator rather than global, and each capped at
/// [`MAX_INDEXED_DISPUTES_PER_KEY`].
///
/// # Migration note
///
/// This replaces the single `Map<u64, Dispute>` previously stored in
/// instance storage under the `disputes` symbol. There is no automatic
/// migration: a contract upgrading from the old layout must re-key any
/// existing disputes out of that `Map` into `DataKey::Dispute(id)` (and
/// rebuild the three secondary indexes from them) before deploying this
/// version, or those disputes become unreachable through this module even
/// though the old `Map` value remains in instance storage under its old
/// key until explicitly removed.
#[derive(Clone)]
#[contracttype]
pub(crate) enum DataKey {
    Dispute(u64),
    TransactionDisputeIds(u64),
    AuctionDisputeIds(u64),
    InitiatorDisputeIds(Address),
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

/// Appends `id` to the index at `key`, dropping the oldest id first once
/// the index reaches [`MAX_INDEXED_DISPUTES_PER_KEY`].
fn append_to_index(env: &Env, key: &DataKey, id: u64) {
    let mut ids: Vec<u64> = env
        .storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| Vec::new(env));
    if ids.len() >= MAX_INDEXED_DISPUTES_PER_KEY {
        ids.pop_front();
    }
    ids.push_back(id);
    env.storage().persistent().set(key, &ids);
    extend_persistent_ttl(env, key);
}

/// Reads every id in the index at `key`, in order, and resolves each
/// through `Dispute(id)` — missing ids (removed since being indexed) are
/// silently skipped.
fn resolve_index(env: &Env, key: &DataKey) -> Vec<Dispute> {
    let ids: Vec<u64> = env
        .storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| Vec::new(env));
    if env.storage().persistent().has(key) {
        extend_persistent_ttl(env, key);
    }
    let mut result = Vec::new(env);
    for id in ids.iter() {
        if let Some(dispute) = env.storage().persistent().get(&DataKey::Dispute(id)) {
            result.push_back(dispute);
        }
    }
    result
}

/// Storage manager for disputes
pub struct DisputeStore;

impl DisputeStore {
    /// Get the next available dispute ID
    pub fn next_id(env: &Env) -> u64 {
        let current_id: u64 = env.storage().instance().get(&NEXT_DISPUTE_ID).unwrap_or(1);
        let next_id = current_id + 1;
        env.storage().instance().set(&NEXT_DISPUTE_ID, &next_id);
        extend_instance_ttl(env);
        current_id
    }

    /// The highest dispute id ever issued (0 if none yet).
    fn max_issued_id(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get::<_, u64>(&NEXT_DISPUTE_ID)
            .unwrap_or(1)
            - 1
    }

    /// Store a dispute
    pub fn put(env: &Env, dispute: &Dispute) -> Result<(), SettlementError> {
        let key = DataKey::Dispute(dispute.dispute_id);
        if !env.storage().persistent().has(&key) {
            append_to_index(
                env,
                &DataKey::TransactionDisputeIds(dispute.transaction_id),
                dispute.dispute_id,
            );
            if let Some(auction_id) = dispute.auction_id {
                append_to_index(
                    env,
                    &DataKey::AuctionDisputeIds(auction_id),
                    dispute.dispute_id,
                );
            }
            append_to_index(
                env,
                &DataKey::InitiatorDisputeIds(dispute.initiator.clone()),
                dispute.dispute_id,
            );
        }

        env.storage().persistent().set(&key, dispute);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get a dispute by ID
    pub fn get(env: &Env, dispute_id: u64) -> Result<Dispute, SettlementError> {
        let key = DataKey::Dispute(dispute_id);
        let dispute = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::DisputeNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(dispute)
    }

    /// Update a dispute
    pub fn update(env: &Env, dispute: &Dispute) -> Result<(), SettlementError> {
        Self::put(env, dispute)
    }

    /// Remove a dispute
    pub fn remove(env: &Env, dispute_id: u64) -> Result<(), SettlementError> {
        let key = DataKey::Dispute(dispute_id);
        if !env.storage().persistent().has(&key) {
            return Err(SettlementError::DisputeNotFound);
        }
        env.storage().persistent().remove(&key);
        Ok(())
    }

    /// Get disputes by transaction ID
    pub fn get_by_transaction(env: &Env, transaction_id: u64) -> Vec<Dispute> {
        resolve_index(env, &DataKey::TransactionDisputeIds(transaction_id))
    }

    /// Get disputes by auction ID
    pub fn get_by_auction(env: &Env, auction_id: u64) -> Vec<Dispute> {
        resolve_index(env, &DataKey::AuctionDisputeIds(auction_id))
    }

    /// Get disputes by initiator
    pub fn get_by_initiator(env: &Env, initiator: &Address) -> Vec<Dispute> {
        resolve_index(env, &DataKey::InitiatorDisputeIds(initiator.clone()))
    }

    /// Get active disputes (not resolved)
    pub fn get_active(env: &Env) -> Vec<Dispute> {
        let max_id = Self::max_issued_id(env);
        let mut result = Vec::new(env);
        for id in 1..=max_id {
            let key = DataKey::Dispute(id);
            if let Some(dispute) = env.storage().persistent().get::<_, Dispute>(&key) {
                if dispute.resolved_at == 0 {
                    extend_persistent_ttl(env, &key);
                    result.push_back(dispute);
                }
            }
        }
        result
    }

    /// Get resolved disputes
    pub fn get_resolved(env: &Env) -> Vec<Dispute> {
        let max_id = Self::max_issued_id(env);
        let mut result = Vec::new(env);
        for id in 1..=max_id {
            let key = DataKey::Dispute(id);
            if let Some(dispute) = env.storage().persistent().get::<_, Dispute>(&key) {
                if dispute.resolved_at != 0 {
                    extend_persistent_ttl(env, &key);
                    result.push_back(dispute);
                }
            }
        }
        result
    }

    /// Check if a dispute exists for a transaction
    pub fn exists_for_transaction(env: &Env, transaction_id: u64) -> bool {
        !Self::get_by_transaction(env, transaction_id).is_empty()
    }

    /// Check if a dispute exists for an auction
    pub fn exists_for_auction(env: &Env, auction_id: u64) -> bool {
        !Self::get_by_auction(env, auction_id).is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::{DisputeStore, MAX_INDEXED_DISPUTES_PER_KEY};
    use crate::settlement_core::MarketplaceSettlement;
    use crate::types::Dispute;
    use soroban_sdk::{
        testutils::{storage::Instance as _, Address as _},
        Address, Bytes, Env, Map, Vec,
    };

    fn sample_dispute(
        env: &Env,
        id: u64,
        transaction_id: u64,
        auction_id: Option<u64>,
        initiator: &Address,
    ) -> Dispute {
        Dispute {
            dispute_id: id,
            transaction_id,
            auction_id,
            initiator: initiator.clone(),
            reason: Bytes::from_slice(env, b"reason"),
            evidence_uri: None,
            arbitrators: Vec::new(env),
            votes: Map::new(env),
            required_votes: 1,
            created_at: 0,
            resolved_at: 0,
            resolution: 0,
            settled_at: 0,
        }
    }

    #[test]
    fn instance_storage_stays_constant_size_as_disputes_grow() {
        let instance_entries_after = |count: u64| -> u32 {
            let env = Env::default();
            env.cost_estimate().budget().reset_unlimited();
            let contract = env.register(MarketplaceSettlement, ());
            let initiator = Address::generate(&env);

            env.as_contract(&contract, || {
                for i in 0..count {
                    let id = DisputeStore::next_id(&env);
                    DisputeStore::put(&env, &sample_dispute(&env, id, i + 1, None, &initiator))
                        .unwrap();
                }
                env.storage().instance().all().len()
            })
        };

        let after_few = instance_entries_after(3);
        let after_many = instance_entries_after(200);
        assert_eq!(
            after_few, after_many,
            "instance storage must not grow with the number of disputes"
        );
    }

    #[test]
    fn get_by_transaction_and_by_auction_and_by_initiator_return_matching_disputes_only() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let initiator = Address::generate(&env);
        let other = Address::generate(&env);

        env.as_contract(&contract, || {
            let id1 = DisputeStore::next_id(&env);
            DisputeStore::put(&env, &sample_dispute(&env, id1, 100, None, &initiator)).unwrap();

            let id2 = DisputeStore::next_id(&env);
            DisputeStore::put(&env, &sample_dispute(&env, id2, 200, Some(7), &initiator)).unwrap();

            let id3 = DisputeStore::next_id(&env);
            DisputeStore::put(&env, &sample_dispute(&env, id3, 300, None, &other)).unwrap();

            assert_eq!(DisputeStore::get_by_transaction(&env, 100).len(), 1);
            assert_eq!(DisputeStore::get_by_transaction(&env, 200).len(), 1);
            assert_eq!(DisputeStore::get_by_auction(&env, 7).len(), 1);
            assert!(DisputeStore::get_by_auction(&env, 999).is_empty());

            let by_initiator = DisputeStore::get_by_initiator(&env, &initiator);
            assert_eq!(by_initiator.len(), 2);
            assert_eq!(DisputeStore::get_by_initiator(&env, &other).len(), 1);

            assert!(DisputeStore::exists_for_transaction(&env, 100));
            assert!(!DisputeStore::exists_for_transaction(&env, 999));
            assert!(DisputeStore::exists_for_auction(&env, 7));
            assert!(!DisputeStore::exists_for_auction(&env, 999));
        });
    }

    #[test]
    fn get_active_and_get_resolved_split_disputes_by_resolution_state() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let initiator = Address::generate(&env);

        env.as_contract(&contract, || {
            let active_id = DisputeStore::next_id(&env);
            DisputeStore::put(&env, &sample_dispute(&env, active_id, 1, None, &initiator)).unwrap();

            let resolved_id = DisputeStore::next_id(&env);
            let mut resolved = sample_dispute(&env, resolved_id, 2, None, &initiator);
            resolved.resolved_at = 123;
            DisputeStore::put(&env, &resolved).unwrap();

            let active = DisputeStore::get_active(&env);
            assert_eq!(active.len(), 1);
            assert_eq!(active.get_unchecked(0).dispute_id, active_id);

            let resolved_list = DisputeStore::get_resolved(&env);
            assert_eq!(resolved_list.len(), 1);
            assert_eq!(resolved_list.get_unchecked(0).dispute_id, resolved_id);
        });
    }

    #[test]
    fn get_by_initiator_drops_the_oldest_id_once_the_index_cap_is_reached() {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        let contract = env.register(MarketplaceSettlement, ());
        let initiator = Address::generate(&env);

        env.as_contract(&contract, || {
            let mut first_id = None;
            for i in 0..(MAX_INDEXED_DISPUTES_PER_KEY + 1) {
                let id = DisputeStore::next_id(&env);
                if first_id.is_none() {
                    first_id = Some(id);
                }
                DisputeStore::put(
                    &env,
                    &sample_dispute(&env, id, u64::from(i) + 1, None, &initiator),
                )
                .unwrap();
            }

            let by_initiator = DisputeStore::get_by_initiator(&env, &initiator);
            assert_eq!(by_initiator.len(), MAX_INDEXED_DISPUTES_PER_KEY);
            for dispute in by_initiator.iter() {
                assert_ne!(dispute.dispute_id, first_id.unwrap());
            }

            // The dropped-from-the-index dispute is still directly readable.
            assert!(DisputeStore::get(&env, first_id.unwrap()).is_ok());
        });
    }

    #[test]
    fn removed_dispute_disappears_from_get() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let initiator = Address::generate(&env);

        env.as_contract(&contract, || {
            let id = DisputeStore::next_id(&env);
            DisputeStore::put(&env, &sample_dispute(&env, id, 1, None, &initiator)).unwrap();
            assert!(DisputeStore::get(&env, id).is_ok());

            DisputeStore::remove(&env, id).unwrap();
            assert!(DisputeStore::get(&env, id).is_err());
            assert!(DisputeStore::remove(&env, id).is_err());
        });
    }
}
