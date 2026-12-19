use crate::error::SettlementError;
use crate::storage::ttl::{
    extend_instance_ttl, PERSISTENT_TTL_EXTEND_TO_LEDGERS, PERSISTENT_TTL_THRESHOLD_LEDGERS,
};
use crate::types::{BundleTransaction, SaleTransaction, TradeTransaction};
use soroban_sdk::{contracttype, symbol_short, Address, Env, Symbol, Vec};

// Instance counters (#801): small, fixed-size values, unlike the
// per-transaction records below, so they stay in instance storage.
pub const NEXT_SALE_ID: Symbol = symbol_short!("next_sale");
pub const NEXT_TRADE_ID: Symbol = symbol_short!("next_trd");
pub const NEXT_BUNDLE_ID: Symbol = symbol_short!("next_bndl");

/// Most sale transactions `SaleTransactionStore::get_all` returns in one call.
pub const MAX_SALE_TRANSACTIONS_PAGE: u32 = 50;

/// Most ids `get_by_seller`/`get_by_buyer` keeps per address (#801). Once an
/// address crosses this, the oldest id is dropped from the index so the
/// index itself can't reintroduce the unbounded-growth problem this module
/// moved away from — the underlying `Sale(id)` record is untouched and
/// still reachable directly by id; it just drops out of these two lookups.
pub const MAX_INDEXED_SALES_PER_ADDRESS: u32 = 500;

/// Per-key persistent storage (#801): each sale/trade/bundle lives under
/// its own key instead of inside one ever-growing `Map` value, so a new
/// transaction no longer makes every later call on *any* transaction read
/// and rewrite a bigger value. `SellerSaleIds`/`BuyerSaleIds` are the
/// secondary indexes `get_by_seller`/`get_by_buyer` need, scoped per
/// address rather than global and capped at
/// [`MAX_INDEXED_SALES_PER_ADDRESS`].
///
/// # Migration note
///
/// This replaces the single `Map<u64, SaleTransaction>` (and the trade/
/// bundle equivalents) previously stored in instance storage under the
/// `sale_tx`/`trade_tx`/`bndl_tx` symbols. There is no automatic migration:
/// a contract upgrading from the old layout must re-key any existing
/// entries out of those `Map`s into `DataKey::Sale(id)` /
/// `DataKey::Trade(id)` / `DataKey::Bundle(id)` (and rebuild
/// `SellerSaleIds`/`BuyerSaleIds` from them) before deploying this version,
/// or those entries become unreachable through `get`/`get_all`/
/// `get_by_seller`/`get_by_buyer` even though the old `Map` values remain
/// in instance storage under their old keys until explicitly removed.
#[derive(Clone)]
#[contracttype]
pub(crate) enum DataKey {
    Sale(u64),
    Trade(u64),
    Bundle(u64),
    SellerSaleIds(Address),
    BuyerSaleIds(Address),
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

/// Appends `id` to the address-scoped index at `key`, dropping the oldest
/// id first once the index reaches [`MAX_INDEXED_SALES_PER_ADDRESS`].
fn append_to_index(env: &Env, key: &DataKey, id: u64) {
    let mut ids: Vec<u64> = env
        .storage()
        .persistent()
        .get(key)
        .unwrap_or_else(|| Vec::new(env));
    if ids.len() >= MAX_INDEXED_SALES_PER_ADDRESS {
        ids.pop_front();
    }
    ids.push_back(id);
    env.storage().persistent().set(key, &ids);
    extend_persistent_ttl(env, key);
}

/// Reads every id in the address-scoped index at `key`, in order, and
/// resolves each through `resolve` — missing ids (removed since being
/// indexed) are silently skipped.
fn resolve_index<T>(env: &Env, key: &DataKey, resolve: impl Fn(&Env, u64) -> Option<T>) -> Vec<T>
where
    T: soroban_sdk::IntoVal<Env, soroban_sdk::Val> + soroban_sdk::TryFromVal<Env, soroban_sdk::Val>,
{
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
        if let Some(value) = resolve(env, id) {
            result.push_back(value);
        }
    }
    result
}

/// Storage manager for sale transactions
pub struct SaleTransactionStore;

impl SaleTransactionStore {
    /// Get the next available sale transaction ID
    pub fn next_id(env: &Env) -> u64 {
        let current_id: u64 = env.storage().instance().get(&NEXT_SALE_ID).unwrap_or(1);
        let next_id = current_id + 1;
        env.storage().instance().set(&NEXT_SALE_ID, &next_id);
        extend_instance_ttl(env);
        current_id
    }

    /// The highest sale transaction id ever issued (0 if none yet).
    fn max_issued_id(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get::<_, u64>(&NEXT_SALE_ID)
            .unwrap_or(1)
            - 1
    }

    /// Store a sale transaction
    pub fn put(env: &Env, transaction: &SaleTransaction) -> Result<(), SettlementError> {
        let key = DataKey::Sale(transaction.transaction_id);
        let previous: Option<SaleTransaction> = env.storage().persistent().get(&key);

        if previous.is_none() {
            append_to_index(
                env,
                &DataKey::SellerSaleIds(transaction.seller.clone()),
                transaction.transaction_id,
            );
        }

        let had_buyer = previous.and_then(|p| p.buyer);
        if had_buyer.is_none() {
            if let Some(buyer) = &transaction.buyer {
                append_to_index(
                    env,
                    &DataKey::BuyerSaleIds(buyer.clone()),
                    transaction.transaction_id,
                );
            }
        }

        env.storage().persistent().set(&key, transaction);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get a sale transaction by ID
    pub fn get(env: &Env, transaction_id: u64) -> Result<SaleTransaction, SettlementError> {
        let key = DataKey::Sale(transaction_id);
        let transaction = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::TransactionNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(transaction)
    }

    /// Update a sale transaction
    pub fn update(env: &Env, transaction: &SaleTransaction) -> Result<(), SettlementError> {
        Self::put(env, transaction)
    }

    /// Remove a sale transaction
    pub fn remove(env: &Env, transaction_id: u64) -> Result<(), SettlementError> {
        let key = DataKey::Sale(transaction_id);
        if !env.storage().persistent().has(&key) {
            return Err(SettlementError::TransactionNotFound);
        }
        env.storage().persistent().remove(&key);
        Ok(())
    }

    /// Get one page of sale transactions, in ascending transaction ID order.
    ///
    /// Returns the transactions whose ID is greater than `start_after_id`. IDs
    /// start at 1, so pass 0 for the first page, then the last
    /// `transaction_id` received for each following page. An empty page means
    /// there are no more transactions.
    ///
    /// `limit` is capped at [`MAX_SALE_TRANSACTIONS_PAGE`]; a larger value
    /// returns a page of that size rather than an error.
    pub fn get_all(env: &Env, start_after_id: u64, limit: u32) -> Vec<SaleTransaction> {
        let max_id = Self::max_issued_id(env);
        let capped_limit = limit.min(MAX_SALE_TRANSACTIONS_PAGE);

        let mut result = Vec::new(env);
        let mut id = start_after_id.saturating_add(1);
        while id <= max_id && result.len() < capped_limit {
            let key = DataKey::Sale(id);
            if let Some(tx) = env.storage().persistent().get(&key) {
                extend_persistent_ttl(env, &key);
                result.push_back(tx);
            }
            id += 1;
        }
        result
    }

    /// Get transactions by seller
    pub fn get_by_seller(env: &Env, seller: &Address) -> Vec<SaleTransaction> {
        resolve_index(env, &DataKey::SellerSaleIds(seller.clone()), |env, id| {
            env.storage().persistent().get(&DataKey::Sale(id))
        })
    }

    /// Get transactions by buyer
    pub fn get_by_buyer(env: &Env, buyer: &Address) -> Vec<SaleTransaction> {
        resolve_index(env, &DataKey::BuyerSaleIds(buyer.clone()), |env, id| {
            env.storage().persistent().get(&DataKey::Sale(id))
        })
    }
}

/// Storage manager for trade transactions
pub struct TradeTransactionStore;

impl TradeTransactionStore {
    /// Get the next available trade transaction ID
    pub fn next_id(env: &Env) -> u64 {
        let current_id: u64 = env.storage().instance().get(&NEXT_TRADE_ID).unwrap_or(1);
        let next_id = current_id + 1;
        env.storage().instance().set(&NEXT_TRADE_ID, &next_id);
        extend_instance_ttl(env);
        current_id
    }

    /// Store a trade transaction
    pub fn put(env: &Env, transaction: &TradeTransaction) -> Result<(), SettlementError> {
        let key = DataKey::Trade(transaction.trade_id);
        env.storage().persistent().set(&key, transaction);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get a trade transaction by ID
    pub fn get(env: &Env, trade_id: u64) -> Result<TradeTransaction, SettlementError> {
        let key = DataKey::Trade(trade_id);
        let transaction = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::TransactionNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(transaction)
    }

    /// Update a trade transaction
    pub fn update(env: &Env, transaction: &TradeTransaction) -> Result<(), SettlementError> {
        Self::put(env, transaction)
    }
}

/// Storage manager for bundle transactions
pub struct BundleTransactionStore;

impl BundleTransactionStore {
    /// Get the next available bundle transaction ID
    pub fn next_id(env: &Env) -> u64 {
        let current_id: u64 = env.storage().instance().get(&NEXT_BUNDLE_ID).unwrap_or(1);
        let next_id = current_id + 1;
        env.storage().instance().set(&NEXT_BUNDLE_ID, &next_id);
        extend_instance_ttl(env);
        current_id
    }

    /// Store a bundle transaction
    pub fn put(env: &Env, transaction: &BundleTransaction) -> Result<(), SettlementError> {
        let key = DataKey::Bundle(transaction.bundle_id);
        env.storage().persistent().set(&key, transaction);
        extend_persistent_ttl(env, &key);
        Ok(())
    }

    /// Get a bundle transaction by ID
    pub fn get(env: &Env, bundle_id: u64) -> Result<BundleTransaction, SettlementError> {
        let key = DataKey::Bundle(bundle_id);
        let transaction = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SettlementError::TransactionNotFound)?;
        extend_persistent_ttl(env, &key);
        Ok(transaction)
    }

    /// Update a bundle transaction
    pub fn update(env: &Env, transaction: &BundleTransaction) -> Result<(), SettlementError> {
        Self::put(env, transaction)
    }
}

#[cfg(test)]
mod tests {
    use super::{SaleTransactionStore, MAX_INDEXED_SALES_PER_ADDRESS, MAX_SALE_TRANSACTIONS_PAGE};
    use crate::settlement_core::MarketplaceSettlement;
    use crate::types::{Asset, RoyaltyDistribution, SaleTransaction, TransactionState};
    use soroban_sdk::{
        testutils::{storage::Instance as _, Address as _},
        vec, Address, Env, Map, Vec,
    };

    fn sample_sale(
        env: &Env,
        account: &Address,
        id: u64,
        buyer: Option<Address>,
    ) -> SaleTransaction {
        SaleTransaction {
            transaction_id: id,
            seller: account.clone(),
            buyer,
            nft_address: account.clone(),
            token_id: 1,
            price: 100,
            currency: Asset::NativeXLM,
            state: TransactionState::Pending,
            created_at: 0,
            expires_at: 1_000,
            escrow_address: account.clone(),
            royalty_info: RoyaltyDistribution {
                creator_address: account.clone(),
                creator_percentage: 0,
                seller_address: account.clone(),
                seller_percentage: 10_000,
                platform_address: account.clone(),
                platform_percentage: 0,
                total_amount: 100,
                amounts: Map::new(env),
            },
            platform_fee: 0,
        }
    }

    /// Runs `check` inside a contract holding sales with IDs 1 to `count`.
    fn with_sales(count: u64, check: impl FnOnce(&Env)) {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let account = Address::generate(&env);

        env.as_contract(&contract, || {
            for _ in 0..count {
                let id = SaleTransactionStore::next_id(&env);
                let sale = sample_sale(&env, &account, id, None);
                SaleTransactionStore::put(&env, &sale).unwrap();
            }
            check(&env);
        });
    }

    fn page_ids(env: &Env, start_after_id: u64, limit: u32) -> Vec<u64> {
        let mut ids = Vec::new(env);
        for sale in SaleTransactionStore::get_all(env, start_after_id, limit).iter() {
            ids.push_back(sale.transaction_id);
        }
        ids
    }

    #[test]
    fn get_all_starts_with_the_first_page() {
        with_sales(5, |env| {
            assert_eq!(page_ids(env, 0, 2), vec![env, 1, 2]);
        });
    }

    #[test]
    fn get_all_returns_full_pages_after_the_first() {
        with_sales(5, |env| {
            assert_eq!(page_ids(env, 2, 2), vec![env, 3, 4]);
            assert_eq!(page_ids(env, 4, 2), vec![env, 5]);
        });
    }

    #[test]
    fn get_all_is_empty_past_the_last_transaction() {
        with_sales(5, |env| {
            assert!(page_ids(env, 5, 2).is_empty());
            assert!(page_ids(env, u64::MAX, 2).is_empty());
        });
    }

    #[test]
    fn get_all_is_empty_without_transactions_or_with_a_zero_limit() {
        with_sales(0, |env| assert!(page_ids(env, 0, 10).is_empty()));
        with_sales(1, |env| assert!(page_ids(env, 0, 0).is_empty()));
    }

    #[test]
    fn get_all_continues_after_a_removed_transaction() {
        with_sales(6, |env| {
            SaleTransactionStore::remove(env, 2).unwrap();
            SaleTransactionStore::remove(env, 4).unwrap();

            // The cursor itself may have been removed since the last page.
            assert_eq!(page_ids(env, 2, 2), vec![env, 3, 5]);
            assert_eq!(page_ids(env, 0, 3), vec![env, 1, 3, 5]);
        });
    }

    #[test]
    fn get_all_clamps_the_limit_to_the_page_maximum() {
        let count = u64::from(MAX_SALE_TRANSACTIONS_PAGE) + 1;
        with_sales(count, |env| {
            let first = page_ids(env, 0, u32::MAX);
            assert_eq!(first.len(), MAX_SALE_TRANSACTIONS_PAGE);
            assert_eq!(
                page_ids(env, first.last().unwrap(), u32::MAX),
                vec![env, count]
            );
        });
    }

    // ─── Per-key storage + seller/buyer indexes (#801) ─────────────────────

    #[test]
    fn instance_storage_stays_constant_size_as_sales_grow() {
        let instance_entries_after = |count: u64| -> u32 {
            let env = Env::default();
            env.cost_estimate().budget().reset_unlimited();
            let contract = env.register(MarketplaceSettlement, ());
            let account = Address::generate(&env);

            env.as_contract(&contract, || {
                for _ in 0..count {
                    let id = SaleTransactionStore::next_id(&env);
                    let sale = sample_sale(&env, &account, id, None);
                    SaleTransactionStore::put(&env, &sale).unwrap();
                }
                env.storage().instance().all().len()
            })
        };

        let after_few = instance_entries_after(3);
        let after_many = instance_entries_after(200);
        assert_eq!(
            after_few, after_many,
            "instance storage must not grow with the number of sales"
        );
    }

    #[test]
    fn get_by_seller_and_get_by_buyer_return_matching_sales_only() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);
        let buyer = Address::generate(&env);
        let other = Address::generate(&env);

        env.as_contract(&contract, || {
            let id1 = SaleTransactionStore::next_id(&env);
            SaleTransactionStore::put(&env, &sample_sale(&env, &seller, id1, None)).unwrap();

            let id2 = SaleTransactionStore::next_id(&env);
            SaleTransactionStore::put(&env, &sample_sale(&env, &seller, id2, Some(buyer.clone())))
                .unwrap();

            let id3 = SaleTransactionStore::next_id(&env);
            SaleTransactionStore::put(&env, &sample_sale(&env, &other, id3, None)).unwrap();

            let by_seller = SaleTransactionStore::get_by_seller(&env, &seller);
            assert_eq!(by_seller.len(), 2);
            for sale in by_seller.iter() {
                assert_eq!(sale.seller, seller);
            }

            let by_buyer = SaleTransactionStore::get_by_buyer(&env, &buyer);
            assert_eq!(by_buyer.len(), 1);
            assert_eq!(by_buyer.get_unchecked(0).transaction_id, id2);

            assert!(SaleTransactionStore::get_by_seller(&env, &other).len() == 1);
            assert!(SaleTransactionStore::get_by_buyer(&env, &other).is_empty());
        });
    }

    #[test]
    fn get_by_buyer_picks_up_a_buyer_assigned_after_creation() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);
        let buyer = Address::generate(&env);

        env.as_contract(&contract, || {
            let id = SaleTransactionStore::next_id(&env);
            SaleTransactionStore::put(&env, &sample_sale(&env, &seller, id, None)).unwrap();
            assert!(SaleTransactionStore::get_by_buyer(&env, &buyer).is_empty());

            // The buyer is assigned later via `update`, not at creation.
            let mut sale = SaleTransactionStore::get(&env, id).unwrap();
            sale.buyer = Some(buyer.clone());
            SaleTransactionStore::update(&env, &sale).unwrap();

            let by_buyer = SaleTransactionStore::get_by_buyer(&env, &buyer);
            assert_eq!(by_buyer.len(), 1);
            assert_eq!(by_buyer.get_unchecked(0).transaction_id, id);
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
            let mut last_id = 0;
            for _ in 0..(MAX_INDEXED_SALES_PER_ADDRESS + 1) {
                let id = SaleTransactionStore::next_id(&env);
                if first_id.is_none() {
                    first_id = Some(id);
                }
                last_id = id;
                SaleTransactionStore::put(&env, &sample_sale(&env, &seller, id, None)).unwrap();
            }

            let by_seller = SaleTransactionStore::get_by_seller(&env, &seller);
            assert_eq!(by_seller.len(), MAX_INDEXED_SALES_PER_ADDRESS);
            for sale in by_seller.iter() {
                assert_ne!(sale.transaction_id, first_id.unwrap());
            }

            // The dropped-from-the-index sale is still directly readable by id.
            assert!(SaleTransactionStore::get(&env, first_id.unwrap()).is_ok());
            assert!(SaleTransactionStore::get(&env, last_id).is_ok());
        });
    }

    #[test]
    fn removed_sale_disappears_from_get_but_its_id_is_no_longer_reachable() {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let seller = Address::generate(&env);

        env.as_contract(&contract, || {
            let id = SaleTransactionStore::next_id(&env);
            SaleTransactionStore::put(&env, &sample_sale(&env, &seller, id, None)).unwrap();
            assert!(SaleTransactionStore::get(&env, id).is_ok());

            SaleTransactionStore::remove(&env, id).unwrap();
            assert!(SaleTransactionStore::get(&env, id).is_err());
            assert!(SaleTransactionStore::remove(&env, id).is_err());
        });
    }
}
