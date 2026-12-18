use crate::storage::ttl::{PERSISTENT_TTL_EXTEND_TO_LEDGERS, PERSISTENT_TTL_THRESHOLD_LEDGERS};
use soroban_sdk::{contracttype, Address, Env};

#[contracttype]
pub enum AllowlistKey {
    Token(Address),
    Nft(Address),
}

pub struct AllowlistStore;

impl AllowlistStore {
    /// Check if a token contract is in the allowlist
    pub fn is_token_allowed(env: &Env, contract: &Address) -> bool {
        let key = AllowlistKey::Token(contract.clone());
        if env.storage().persistent().has(&key) {
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_TTL_THRESHOLD_LEDGERS,
                PERSISTENT_TTL_EXTEND_TO_LEDGERS,
            );
        }
        env.storage().persistent().get(&key).unwrap_or(false)
    }

    /// Set a token contract's allowlist status
    pub fn set_token_allowed(env: &Env, contract: &Address, allowed: bool) {
        let key = AllowlistKey::Token(contract.clone());
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_TTL_THRESHOLD_LEDGERS,
                PERSISTENT_TTL_EXTEND_TO_LEDGERS,
            );
        } else {
            env.storage().persistent().remove(&key);
        }
    }

    /// Check if an NFT contract is in the allowlist
    pub fn is_nft_allowed(env: &Env, contract: &Address) -> bool {
        let key = AllowlistKey::Nft(contract.clone());
        if env.storage().persistent().has(&key) {
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_TTL_THRESHOLD_LEDGERS,
                PERSISTENT_TTL_EXTEND_TO_LEDGERS,
            );
        }
        env.storage().persistent().get(&key).unwrap_or(false)
    }

    /// Set an NFT contract's allowlist status
    pub fn set_nft_allowed(env: &Env, contract: &Address, allowed: bool) {
        let key = AllowlistKey::Nft(contract.clone());
        if allowed {
            env.storage().persistent().set(&key, &true);
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_TTL_THRESHOLD_LEDGERS,
                PERSISTENT_TTL_EXTEND_TO_LEDGERS,
            );
        } else {
            env.storage().persistent().remove(&key);
        }
    }
}
