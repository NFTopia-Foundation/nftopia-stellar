use soroban_sdk::{Address, Env, contractevent};

#[contractevent]
#[derive(Clone, Debug)]
pub struct Mint {
    pub to: Address,
    pub token_id: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Burn {
    pub from: Address,
    pub token_id: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct BurnFailed {
    pub token_id: u64,
    pub caller: Address,
    pub reason: u32, // ContractError code
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Transfer {
    pub from: Address,
    pub to: Address,
    pub token_id: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct Approval {
    pub owner: Address,
    pub approved: Address,
    pub token_id: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct ApprovalForAll {
    pub owner: Address,
    pub operator: Address,
    pub approved: bool,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct MetadataUpdate {
    pub token_id: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct RoyaltyUpdate {
    pub recipient: Address,
    pub percentage: u32,
}

/// Emitted when the supply cap is updated by the admin.
#[contractevent(topics = ["supply_cap_updated"])]
#[derive(Clone, Debug, PartialEq)]
pub struct SupplyCapUpdated {
    pub old_cap: u64,
    pub new_cap: u64,
    pub updated_at: u64,
}

/// Emitted when the remaining supply drops to or below 10 tokens.
#[contractevent(topics = ["supply_approaching_cap"])]
#[derive(Clone, Debug, PartialEq)]
pub struct SupplyApproachingCap {
    pub remaining: u64,
    pub total_cap: u64,
}

/// Emitted when the supply cap is reached (remaining supply = 0).
#[contractevent(topics = ["supply_cap_reached"])]
#[derive(Clone, Debug, PartialEq)]
pub struct SupplyCapReached {
    pub total_supply: u64,
    pub max_supply: u64,
}

pub fn emit_mint(env: &Env, to: Address, token_id: u64) {
    Mint { to, token_id }.publish(env);
}

pub fn emit_burn(env: &Env, from: Address, token_id: u64) {
    Burn { from, token_id }.publish(env);
}

pub fn emit_burn_failed(env: &Env, token_id: u64, caller: Address, reason: u32) {
    BurnFailed {
        token_id,
        caller,
        reason,
    }
    .publish(env);
}

pub fn emit_transfer(env: &Env, from: Address, to: Address, token_id: u64) {
    Transfer { from, to, token_id }.publish(env);
}

pub fn emit_approval(env: &Env, owner: Address, approved: Address, token_id: u64) {
    Approval {
        owner,
        approved,
        token_id,
    }
    .publish(env);
}

pub fn emit_approval_for_all(env: &Env, owner: Address, operator: Address, approved: bool) {
    ApprovalForAll {
        owner,
        operator,
        approved,
    }
    .publish(env);
}

pub fn emit_metadata_update(env: &Env, token_id: u64) {
    MetadataUpdate { token_id }.publish(env);
}

pub fn emit_royalty_update(env: &Env, recipient: Address, percentage: u32) {
    RoyaltyUpdate {
        recipient,
        percentage,
    }
    .publish(env);
}

pub fn emit_supply_cap_updated(env: &Env, old_cap: u64, new_cap: u64) {
    let payload = SupplyCapUpdated {
        old_cap,
        new_cap,
        updated_at: env.ledger().timestamp(),
    };
    payload.publish(env);
}

pub fn emit_supply_approaching_cap(env: &Env, remaining: u64, total_cap: u64) {
    let payload = SupplyApproachingCap {
        remaining,
        total_cap,
    };
    payload.publish(env);
}

pub fn emit_supply_cap_reached(env: &Env, total_supply: u64, max_supply: u64) {
    let payload = SupplyCapReached {
        total_supply,
        max_supply,
    };
    payload.publish(env);
}
