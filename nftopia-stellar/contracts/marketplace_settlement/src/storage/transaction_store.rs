use crate::error::SettlementError;
use crate::storage::ttl::extend_instance_ttl;
use crate::types::{BundleTransaction, SaleTransaction, TradeTransaction};
use soroban_sdk::{symbol_short, Env, Map, Symbol, Vec};

// Storage keys
pub const SALE_TRANSACTIONS: Symbol = symbol_short!("sale_tx");
pub const TRADE_TRANSACTIONS: Symbol = symbol_short!("trade_tx");
pub const BUNDLE_TRANSACTIONS: Symbol = symbol_short!("bndl_tx");
pub const NEXT_SALE_ID: Symbol = symbol_short!("next_sale");
pub const NEXT_TRADE_ID: Symbol = symbol_short!("next_trd");
pub const NEXT_BUNDLE_ID: Symbol = symbol_short!("next_bndl");

/// Most sale transactions `SaleTransactionStore::get_all` returns in one call.
pub const MAX_SALE_TRANSACTIONS_PAGE: u32 = 50;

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

    /// Store a sale transaction
    pub fn put(env: &Env, transaction: &SaleTransaction) -> Result<(), SettlementError> {
        let mut transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        transactions.set(transaction.transaction_id, transaction.clone());
        env.storage()
            .instance()
            .set(&SALE_TRANSACTIONS, &transactions);
        extend_instance_ttl(env);
        Ok(())
    }

    /// Get a sale transaction by ID
    pub fn get(env: &Env, transaction_id: u64) -> Result<SaleTransaction, SettlementError> {
        let transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .ok_or(SettlementError::TransactionNotFound)?;

        transactions
            .get(transaction_id)
            .ok_or(SettlementError::TransactionNotFound)
    }

    /// Update a sale transaction
    pub fn update(env: &Env, transaction: &SaleTransaction) -> Result<(), SettlementError> {
        Self::put(env, transaction)
    }

    /// Remove a sale transaction
    pub fn remove(env: &Env, transaction_id: u64) -> Result<(), SettlementError> {
        let mut transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .ok_or(SettlementError::TransactionNotFound)?;

        transactions.remove(transaction_id);
        env.storage()
            .instance()
            .set(&SALE_TRANSACTIONS, &transactions);
        extend_instance_ttl(env);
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
        let transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        // Map keys are sorted, so the page start is found without walking the
        // earlier entries, and IDs missing after `remove` don't shift it.
        let ids = transactions.keys();
        let start = match ids.binary_search(start_after_id) {
            Ok(index) => index + 1,
            Err(index) => index,
        };
        let end = start
            .saturating_add(limit.min(MAX_SALE_TRANSACTIONS_PAGE))
            .min(ids.len());

        let mut result = Vec::new(env);
        for index in start..end {
            result.push_back(transactions.get_unchecked(ids.get_unchecked(index)));
        }
        result
    }

    /// Get transactions by seller
    pub fn get_by_seller(env: &Env, seller: &soroban_sdk::Address) -> Vec<SaleTransaction> {
        let transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        let mut result = Vec::new(env);
        for (_, transaction) in transactions.iter() {
            if &transaction.seller == seller {
                result.push_back(transaction);
            }
        }
        result
    }

    /// Get transactions by buyer
    pub fn get_by_buyer(env: &Env, buyer: &soroban_sdk::Address) -> Vec<SaleTransaction> {
        let transactions: Map<u64, SaleTransaction> = env
            .storage()
            .instance()
            .get(&SALE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        let mut result = Vec::new(env);
        for (_, transaction) in transactions.iter() {
            if let Some(buyer_addr) = &transaction.buyer {
                if buyer_addr == buyer {
                    result.push_back(transaction);
                }
            }
        }
        result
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
        let mut transactions: Map<u64, TradeTransaction> = env
            .storage()
            .instance()
            .get(&TRADE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        transactions.set(transaction.trade_id, transaction.clone());
        env.storage()
            .instance()
            .set(&TRADE_TRANSACTIONS, &transactions);
        extend_instance_ttl(env);
        Ok(())
    }

    /// Get a trade transaction by ID
    pub fn get(env: &Env, trade_id: u64) -> Result<TradeTransaction, SettlementError> {
        let transactions: Map<u64, TradeTransaction> = env
            .storage()
            .instance()
            .get(&TRADE_TRANSACTIONS)
            .ok_or(SettlementError::TransactionNotFound)?;

        transactions
            .get(trade_id)
            .ok_or(SettlementError::TransactionNotFound)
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
        let mut transactions: Map<u64, BundleTransaction> = env
            .storage()
            .instance()
            .get(&BUNDLE_TRANSACTIONS)
            .unwrap_or(Map::new(env));

        transactions.set(transaction.bundle_id, transaction.clone());
        env.storage()
            .instance()
            .set(&BUNDLE_TRANSACTIONS, &transactions);
        extend_instance_ttl(env);
        Ok(())
    }

    /// Get a bundle transaction by ID
    pub fn get(env: &Env, bundle_id: u64) -> Result<BundleTransaction, SettlementError> {
        let transactions: Map<u64, BundleTransaction> = env
            .storage()
            .instance()
            .get(&BUNDLE_TRANSACTIONS)
            .ok_or(SettlementError::TransactionNotFound)?;

        transactions
            .get(bundle_id)
            .ok_or(SettlementError::TransactionNotFound)
    }

    /// Update a bundle transaction
    pub fn update(env: &Env, transaction: &BundleTransaction) -> Result<(), SettlementError> {
        Self::put(env, transaction)
    }
}

#[cfg(test)]
mod tests {
    use super::{SaleTransactionStore, MAX_SALE_TRANSACTIONS_PAGE};
    use crate::settlement_core::MarketplaceSettlement;
    use crate::types::{Asset, RoyaltyDistribution, SaleTransaction, TransactionState};
    use soroban_sdk::{testutils::Address as _, vec, Address, Env, Map, Vec};

    /// Runs `check` inside a contract holding sales with IDs 1 to `count`.
    fn with_sales(count: u64, check: impl FnOnce(&Env)) {
        let env = Env::default();
        let contract = env.register(MarketplaceSettlement, ());
        let account = Address::generate(&env);

        env.as_contract(&contract, || {
            for _ in 0..count {
                let sale = SaleTransaction {
                    transaction_id: SaleTransactionStore::next_id(&env),
                    seller: account.clone(),
                    buyer: None,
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
                        amounts: Map::new(&env),
                    },
                    platform_fee: 0,
                };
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
}
