use crate::error::SettlementError;
use crate::storage::ttl::{PERSISTENT_TTL_EXTEND_TO_LEDGERS, PERSISTENT_TTL_THRESHOLD_LEDGERS};
use soroban_sdk::{contracttype, Address, Env, Map, Vec};

/// Block reason enum for categorizing blocks
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub enum BlockReason {
    Scam = 0,
    Sanctioned = 1,
    Suspicious = 2,
    Temporary = 3,
    AdminOverride = 4,
}

/// Block record containing information about a blocked address
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct BlockRecord {
    pub blocked_at: u64,
    pub blocked_by: Address,
    pub reason: BlockReason,
    pub expires_at: Option<u64>,
}

/// Per-key persistent storage (#801): each blocked address's record lives
/// under its own key instead of inside one ever-growing `Map` value, so
/// blocking a new address no longer makes every later `is_blocked` check
/// (the hottest call in this module — run on every sale, bid, dispute and
/// swap entrypoint) read and rewrite a bigger value. `BlockedAddressIndex`
/// is the index [`BlocklistStore::get_blocked_addresses`] needs to
/// reconstruct the `Map` it returns; unlike the index in other
/// `storage/*.rs` modules this isn't capped, since membership only grows
/// while an address stays blocked and shrinks again on unblock/expiry —
/// it tracks the working blocklist, not a transaction history.
///
/// # Migration note
///
/// This replaces the single `Map<Address, BlockRecord>` previously stored
/// in instance storage under the `"blocked_addresses"` string key. There
/// is no automatic migration: a contract upgrading from the old layout
/// must re-key any existing blocks out of that `Map` into
/// `DataKey::Block(address)` (and populate `BlockedAddressIndex` from the
/// same set) before deploying this version, or those blocks become
/// unreachable through this module even though the old `Map` value
/// remains in instance storage under its old key until explicitly
/// removed.
#[derive(Clone)]
#[contracttype]
pub(crate) enum DataKey {
    Block(Address),
    BlockedAddressIndex,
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

fn add_to_index(env: &Env, address: &Address) {
    let mut index: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::BlockedAddressIndex)
        .unwrap_or_else(|| Vec::new(env));
    if !index.contains(address) {
        index.push_back(address.clone());
        env.storage()
            .persistent()
            .set(&DataKey::BlockedAddressIndex, &index);
        extend_persistent_ttl(env, &DataKey::BlockedAddressIndex);
    }
}

fn remove_from_index(env: &Env, address: &Address) {
    let mut index: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::BlockedAddressIndex)
        .unwrap_or_else(|| Vec::new(env));
    if let Some(i) = index.first_index_of(address) {
        index.remove(i);
        env.storage()
            .persistent()
            .set(&DataKey::BlockedAddressIndex, &index);
        extend_persistent_ttl(env, &DataKey::BlockedAddressIndex);
    }
}

/// Blocklist store for managing blocked addresses
pub struct BlocklistStore;

impl BlocklistStore {
    /// Check if an address is blocked
    pub fn is_blocked(env: &Env, address: &Address) -> bool {
        let key = DataKey::Block(address.clone());
        if let Some(record) = env.storage().persistent().get::<_, BlockRecord>(&key) {
            // Check if block has expired
            if let Some(expires_at) = record.expires_at {
                let current_time = env.ledger().timestamp();
                if current_time >= expires_at {
                    // Block has expired, remove it inline (no recursive call)
                    env.storage().persistent().remove(&key);
                    remove_from_index(env, address);
                    return false;
                }
            }
            extend_persistent_ttl(env, &key);
            return true;
        }
        false
    }

    /// Block an address (admin only)
    pub fn block_address(
        env: &Env,
        admin: &Address,
        address: &Address,
        reason: BlockReason,
        expires_at: Option<u64>,
    ) -> Result<(), SettlementError> {
        let key = DataKey::Block(address.clone());
        let record = BlockRecord {
            blocked_at: env.ledger().timestamp(),
            blocked_by: admin.clone(),
            reason,
            expires_at,
        };

        env.storage().persistent().set(&key, &record);
        extend_persistent_ttl(env, &key);
        add_to_index(env, address);

        Ok(())
    }

    /// Unblock an address (admin only)
    pub fn unblock_address(env: &Env, address: &Address) {
        env.storage()
            .persistent()
            .remove(&DataKey::Block(address.clone()));
        remove_from_index(env, address);
    }

    /// Get block record for an address
    pub fn get_block_record(env: &Env, address: &Address) -> Option<BlockRecord> {
        let key = DataKey::Block(address.clone());
        let record = env.storage().persistent().get(&key);
        if record.is_some() {
            extend_persistent_ttl(env, &key);
        }
        record
    }

    /// Get all blocked addresses
    pub fn get_blocked_addresses(env: &Env) -> Map<Address, BlockRecord> {
        let index: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::BlockedAddressIndex)
            .unwrap_or_else(|| Vec::new(env));

        let mut result = Map::new(env);
        for address in index.iter() {
            if let Some(record) = env
                .storage()
                .persistent()
                .get(&DataKey::Block(address.clone()))
            {
                result.set(address, record);
            }
        }
        result
    }

    /// Update block reason (admin only)
    pub fn update_block_reason(
        env: &Env,
        _admin: &Address,
        address: &Address,
        new_reason: BlockReason,
        new_expires_at: Option<u64>,
    ) -> Result<(), SettlementError> {
        let key = DataKey::Block(address.clone());
        if let Some(mut record) = env.storage().persistent().get::<_, BlockRecord>(&key) {
            record.reason = new_reason;
            record.expires_at = new_expires_at;
            env.storage().persistent().set(&key, &record);
            extend_persistent_ttl(env, &key);
            Ok(())
        } else {
            Err(SettlementError::NotFound)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{BlockReason, BlocklistStore};
    use crate::settlement_core::MarketplaceSettlement;
    use soroban_sdk::{
        testutils::{Address as _, Ledger as _},
        Address, Env,
    };

    #[test]
    fn block_then_is_blocked_then_unblock_round_trips() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let admin = Address::generate(&env);
        let address = Address::generate(&env);

        env.as_contract(&contract, || {
            assert!(!BlocklistStore::is_blocked(&env, &address));

            BlocklistStore::block_address(&env, &admin, &address, BlockReason::Scam, None).unwrap();
            assert!(BlocklistStore::is_blocked(&env, &address));
            assert!(BlocklistStore::get_block_record(&env, &address).is_some());
            assert_eq!(BlocklistStore::get_blocked_addresses(&env).len(), 1);

            BlocklistStore::unblock_address(&env, &address);
            assert!(!BlocklistStore::is_blocked(&env, &address));
            assert!(BlocklistStore::get_block_record(&env, &address).is_none());
            assert!(BlocklistStore::get_blocked_addresses(&env).is_empty());
        });
    }

    #[test]
    fn is_blocked_lazily_expires_a_time_limited_block() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let admin = Address::generate(&env);
        let address = Address::generate(&env);

        env.as_contract(&contract, || {
            BlocklistStore::block_address(
                &env,
                &admin,
                &address,
                BlockReason::Temporary,
                Some(100),
            )
            .unwrap();
            assert!(BlocklistStore::is_blocked(&env, &address));
        });

        env.ledger().with_mut(|li| li.timestamp = 200);

        env.as_contract(&contract, || {
            assert!(!BlocklistStore::is_blocked(&env, &address));
            // The lazy expiry must also drop the address from the index.
            assert!(BlocklistStore::get_blocked_addresses(&env).is_empty());
        });
    }

    #[test]
    fn get_blocked_addresses_reflects_multiple_blocks() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let admin = Address::generate(&env);
        let a = Address::generate(&env);
        let b = Address::generate(&env);

        env.as_contract(&contract, || {
            BlocklistStore::block_address(&env, &admin, &a, BlockReason::Scam, None).unwrap();
            BlocklistStore::block_address(&env, &admin, &b, BlockReason::Sanctioned, None).unwrap();

            let all = BlocklistStore::get_blocked_addresses(&env);
            assert_eq!(all.len(), 2);
            assert!(all.contains_key(a.clone()));
            assert!(all.contains_key(b.clone()));

            BlocklistStore::unblock_address(&env, &a);
            let remaining = BlocklistStore::get_blocked_addresses(&env);
            assert_eq!(remaining.len(), 1);
            assert!(remaining.contains_key(b));
        });
    }

    #[test]
    fn update_block_reason_requires_an_existing_block() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let admin = Address::generate(&env);
        let address = Address::generate(&env);

        env.as_contract(&contract, || {
            assert!(BlocklistStore::update_block_reason(
                &env,
                &admin,
                &address,
                BlockReason::Suspicious,
                None
            )
            .is_err());

            BlocklistStore::block_address(&env, &admin, &address, BlockReason::Scam, None).unwrap();
            BlocklistStore::update_block_reason(
                &env,
                &admin,
                &address,
                BlockReason::Suspicious,
                Some(500),
            )
            .unwrap();

            let record = BlocklistStore::get_block_record(&env, &address).unwrap();
            assert_eq!(record.reason, BlockReason::Suspicious);
            assert_eq!(record.expires_at, Some(500));
        });
    }
}
