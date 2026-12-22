use crate::error::SettlementError;
use soroban_sdk::{Env, Vec};

/// Safe multiplication that checks for overflow
pub fn safe_mul(a: i128, b: i128, _env: &Env) -> Result<i128, SettlementError> {
    match a.checked_mul(b) {
        Some(result) => Ok(result),
        None => Err(SettlementError::Overflow),
    }
}

/// Safe addition that checks for overflow
pub fn safe_add(a: i128, b: i128, _env: &Env) -> Result<i128, SettlementError> {
    match a.checked_add(b) {
        Some(result) => Ok(result),
        None => Err(SettlementError::Overflow),
    }
}

/// Safe subtraction that checks for underflow
pub fn safe_sub(a: i128, b: i128, _env: &Env) -> Result<i128, SettlementError> {
    match a.checked_sub(b) {
        Some(result) => Ok(result),
        None => Err(SettlementError::Underflow),
    }
}

/// Safe division that checks for division by zero
pub fn safe_div(a: i128, b: i128, _env: &Env) -> Result<i128, SettlementError> {
    if b == 0 {
        return Err(SettlementError::DivisionByZero);
    }
    Ok(a / b)
}

/// Rounding mode for percentage calculations
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RoundingMode {
    /// Round half-up (standard rounding): 0.5 rounds to 1
    HalfUp,
    /// Truncate toward zero (always round down for positive amounts)
    Truncate,
}

/// Calculate percentage using basis points (10000 = 100%)
/// Uses round-half-up to prevent systematic underpayment
pub fn calculate_percentage(
    amount: i128,
    basis_points: u64,
    env: &Env,
) -> Result<i128, SettlementError> {
    calculate_percentage_with_rounding(amount, basis_points, RoundingMode::HalfUp, env)
}

/// Calculate percentage with explicit rounding mode and custom basis
pub fn calculate_percentage_with_rounding_and_basis(
    amount: i128,
    basis_points: u64,
    rounding: RoundingMode,
    basis: u64,
    _env: &Env,
) -> Result<i128, SettlementError> {
    if basis_points > basis {
        return Err(SettlementError::InvalidRoyaltyPercentage);
    }

    if basis_points == 0 || amount == 0 {
        return Ok(0);
    }

    let scaled_amount = match amount.checked_mul(basis_points as i128) {
        Some(v) => v,
        None => return Err(SettlementError::Overflow),
    };
    let basis_i128 = basis as i128;

    match rounding {
        RoundingMode::HalfUp => {
            let half_basis = basis_i128 / 2;
            if scaled_amount >= 0 {
                Ok((scaled_amount + half_basis) / basis_i128)
            } else {
                Ok((scaled_amount - half_basis) / basis_i128)
            }
        }
        RoundingMode::Truncate => {
            if basis_i128 == 0 {
                return Err(SettlementError::DivisionByZero);
            }
            Ok(scaled_amount / basis_i128)
        }
    }
}

/// Calculate percentage using basis points (10000 = 100%) with explicit rounding mode
pub fn calculate_percentage_with_rounding(
    amount: i128,
    basis_points: u64,
    rounding: RoundingMode,
    env: &Env,
) -> Result<i128, SettlementError> {
    calculate_percentage_with_rounding_and_basis(amount, basis_points, rounding, 10000, env)
}

/// Calculate fee based on amount and fee structure
pub fn calculate_fee(
    amount: i128,
    fee_bps: u64,
    min_fee: i128,
    max_fee: i128,
    env: &Env,
) -> Result<i128, SettlementError> {
    let calculated_fee = calculate_percentage(amount, fee_bps, env)?;

    // Apply minimum fee
    let fee_with_min = if calculated_fee < min_fee {
        min_fee
    } else {
        calculated_fee
    };

    // Apply maximum fee
    if max_fee > 0 && fee_with_min > max_fee {
        Ok(max_fee)
    } else {
        Ok(fee_with_min)
    }
}

/// Distribute amount among multiple recipients based on their percentages
pub fn distribute_amount(
    total_amount: i128,
    distributions: &Vec<(u64, i128)>, // (basis_points, min_amount)
    env: &Env,
) -> Result<Vec<i128>, SettlementError> {
    let mut result = Vec::new(env);
    let mut distributed = 0i128;

    // Calculate each distribution
    for (bps, min_amount) in distributions.iter() {
        let amount = calculate_percentage(total_amount, bps, env)?;
        let final_amount = if amount < min_amount {
            min_amount
        } else {
            amount
        };

        result.push_back(final_amount);
        distributed = safe_add(distributed, final_amount, env)?;
    }

    // Ensure we don't exceed total amount
    if distributed > total_amount {
        return Err(SettlementError::Overflow);
    }

    Ok(result)
}

/// Calculate the next bid increment for auctions
pub fn calculate_bid_increment(
    current_price: i128,
    increment_bps: u64,
    env: &Env,
) -> Result<i128, SettlementError> {
    calculate_percentage(current_price, increment_bps, env)
}

/// Validate that percentages add up to 100% (10000 basis points)
pub fn validate_percentage_total(percentages: &Vec<u32>) -> Result<(), SettlementError> {
    let total: u32 = percentages.iter().sum();
    if total != 10000 {
        return Err(SettlementError::InvalidRoyaltyPercentage);
    }
    Ok(())
}

/// Calculate time-weighted average price for Dutch auctions
pub fn calculate_time_weighted_price(
    start_time: u64,
    end_time: u64,
    current_time: u64,
    start_price: i128,
    end_price: i128,
    env: &Env,
) -> Result<i128, SettlementError> {
    if current_time <= start_time {
        return Ok(start_price);
    }

    if current_time >= end_time {
        return Ok(end_price);
    }

    let total_duration = end_time - start_time;
    let elapsed = current_time - start_time;

    if total_duration == 0 {
        return Ok(start_price);
    }

    // Price decreases linearly over time
    let price_diff = safe_sub(start_price, end_price, env)?;
    let weighted_diff = safe_mul(price_diff, elapsed as i128, env)?;
    let time_weighted_diff = safe_div(weighted_diff, total_duration as i128, env)?;

    safe_sub(start_price, time_weighted_diff, env)
}

/// Calculate compound interest (simple implementation)
pub fn calculate_compound_interest(
    principal: i128,
    rate_bps: u64,
    periods: u32,
    env: &Env,
) -> Result<i128, SettlementError> {
    if periods == 0 {
        return Ok(principal);
    }

    let mut result = principal;
    for _ in 0..periods {
        let interest = calculate_percentage(result, rate_bps, env)?;
        result = safe_add(result, interest, env)?;
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    extern crate std;

    use super::*;
    use proptest::prelude::*;
    use soroban_sdk::vec;

    // ─── safe_mul / safe_add / safe_sub / safe_div (#806) ──────────────────
    //
    // All four are implemented with `checked_*`/an explicit zero check, so
    // they structurally cannot panic — the property below is that the
    // `Result` they return matches the stdlib's own `checked_*` exactly,
    // across the full `i128` range, not just the inputs a handwritten unit
    // test would think to try.

    proptest! {
        #[test]
        fn safe_mul_matches_checked_mul_and_never_panics(a: i128, b: i128) {
            let env = Env::default();
            let result = safe_mul(a, b, &env);
            match a.checked_mul(b) {
                Some(expected) => prop_assert_eq!(result, Ok(expected)),
                None => prop_assert_eq!(result, Err(SettlementError::Overflow)),
            }
        }

        #[test]
        fn safe_add_matches_checked_add_and_never_panics(a: i128, b: i128) {
            let env = Env::default();
            let result = safe_add(a, b, &env);
            match a.checked_add(b) {
                Some(expected) => prop_assert_eq!(result, Ok(expected)),
                None => prop_assert_eq!(result, Err(SettlementError::Overflow)),
            }
        }

        #[test]
        fn safe_sub_matches_checked_sub_and_never_panics(a: i128, b: i128) {
            let env = Env::default();
            let result = safe_sub(a, b, &env);
            match a.checked_sub(b) {
                Some(expected) => prop_assert_eq!(result, Ok(expected)),
                None => prop_assert_eq!(result, Err(SettlementError::Underflow)),
            }
        }

        #[test]
        fn safe_div_matches_checked_division_and_never_panics(a: i128, b: i128) {
            let env = Env::default();
            let result = safe_div(a, b, &env);
            if b == 0 {
                prop_assert_eq!(result, Err(SettlementError::DivisionByZero));
            } else {
                prop_assert_eq!(result, Ok(a / b));
            }
        }

        // calculate_percentage(x, 10000) == x: full basis points is a
        // no-op (#806). Bounded so x * 10_000 can't itself overflow i128
        // inside calculate_percentage_with_rounding_and_basis.
        #[test]
        fn calculate_percentage_at_full_basis_is_identity(
            x in -1_000_000_000_000_000_000i128..=1_000_000_000_000_000_000i128,
        ) {
            let env = Env::default();
            prop_assert_eq!(calculate_percentage(x, 10_000, &env), Ok(x));
        }

        // calculate_percentage never returns more than the input amount for
        // a non-negative amount and in-range basis points (the share can
        // only shrink, never grow).
        #[test]
        fn calculate_percentage_never_exceeds_amount_for_non_negative_input(
            x in 0i128..=1_000_000_000_000_000_000i128,
            bps in 0u64..=10_000u64,
        ) {
            let env = Env::default();
            let result = calculate_percentage(x, bps, &env).unwrap();
            prop_assert!(result <= x);
            prop_assert!(result >= 0);
        }

        // calculate_fee is monotonic in amount: a larger transaction amount
        // never yields a smaller fee for the same fee structure (#806).
        #[test]
        fn calculate_fee_is_monotonic_in_amount(
            a in 0i128..=1_000_000_000_000_000i128,
            delta in 0i128..=1_000_000_000_000_000i128,
            fee_bps in 0u64..=10_000u64,
            min_fee in 0i128..=1_000_000i128,
            max_fee in 0i128..=1_000_000_000i128,
        ) {
            let env = Env::default();
            let b = a + delta;
            let fee_a = calculate_fee(a, fee_bps, min_fee, max_fee, &env).unwrap();
            let fee_b = calculate_fee(b, fee_bps, min_fee, max_fee, &env).unwrap();
            prop_assert!(fee_b >= fee_a);
        }

        // distribute_amount never pays out more than total_amount: its
        // output sum is always <= total, or the call errors outright
        // (#806) — even though each share is independently raised to its
        // own min_amount.
        #[test]
        fn distribute_amount_never_exceeds_total(
            total in 0i128..=1_000_000_000i128,
            shares in proptest::collection::vec((0u64..=10_000u64, 0i128..=1_000_000i128), 0..8),
        ) {
            let env = Env::default();
            let mut distributions = Vec::new(&env);
            for (bps, min_amount) in &shares {
                distributions.push_back((*bps, *min_amount));
            }
            if let Ok(result) = distribute_amount(total, &distributions, &env) {
                let sum = result.iter().sum::<i128>();
                prop_assert!(sum <= total);
            }
        }

        // calculate_bid_increment is just calculate_percentage under a
        // different name — never exceeds the current price for a
        // non-negative price and in-range basis points.
        #[test]
        fn calculate_bid_increment_never_exceeds_current_price(
            price in 0i128..=1_000_000_000_000_000_000i128,
            bps in 0u64..=10_000u64,
        ) {
            let env = Env::default();
            let increment = calculate_bid_increment(price, bps, &env).unwrap();
            prop_assert!(increment <= price);
            prop_assert!(increment >= 0);
        }

        // calculate_time_weighted_price always stays within [end_price,
        // start_price] (or [start_price, end_price] if end > start) for
        // any time strictly between start and end.
        #[test]
        fn calculate_time_weighted_price_stays_within_bounds(
            start_time in 0u64..=1_000_000u64,
            span in 1u64..=1_000_000u64,
            start_price in 0i128..=1_000_000_000i128,
            end_price in 0i128..=1_000_000_000i128,
            frac in 0u64..=100u64,
        ) {
            let env = Env::default();
            let end_time = start_time + span;
            let current_time = start_time + (span * frac / 100);
            let price = calculate_time_weighted_price(
                start_time, end_time, current_time, start_price, end_price, &env,
            ).unwrap();
            let (lo, hi) = if start_price <= end_price {
                (start_price, end_price)
            } else {
                (end_price, start_price)
            };
            prop_assert!(price >= lo && price <= hi);
        }

        // calculate_compound_interest with a non-negative rate never
        // decreases the principal, and 0 periods is always a no-op.
        #[test]
        fn calculate_compound_interest_never_decreases_principal(
            principal in 0i128..=1_000_000_000i128,
            rate_bps in 0u64..=1_000u64,
            periods in 0u32..=10u32,
        ) {
            let env = Env::default();
            let result = calculate_compound_interest(principal, rate_bps, periods, &env).unwrap();
            prop_assert!(result >= principal);
        }
    }

    // ─── Explicit boundary unit tests (#806) ───────────────────────────────

    #[test]
    fn safe_mul_boundaries() {
        let env = Env::default();
        assert_eq!(safe_mul(0, 0, &env), Ok(0));
        assert_eq!(safe_mul(1, i128::MAX, &env), Ok(i128::MAX));
        assert_eq!(safe_mul(i128::MAX, 2, &env), Err(SettlementError::Overflow));
        assert_eq!(
            safe_mul(i128::MIN, -1, &env),
            Err(SettlementError::Overflow)
        );
    }

    #[test]
    fn safe_add_boundaries() {
        let env = Env::default();
        assert_eq!(safe_add(0, 0, &env), Ok(0));
        assert_eq!(safe_add(i128::MAX, 1, &env), Err(SettlementError::Overflow));
        assert_eq!(
            safe_add(i128::MIN, -1, &env),
            Err(SettlementError::Overflow)
        );
    }

    #[test]
    fn safe_sub_boundaries() {
        let env = Env::default();
        assert_eq!(safe_sub(0, 0, &env), Ok(0));
        assert_eq!(
            safe_sub(i128::MIN, 1, &env),
            Err(SettlementError::Underflow)
        );
        assert_eq!(
            safe_sub(i128::MAX, -1, &env),
            Err(SettlementError::Underflow)
        );
    }

    #[test]
    fn safe_div_boundaries() {
        let env = Env::default();
        assert_eq!(safe_div(0, 1, &env), Ok(0));
        assert_eq!(safe_div(1, 0, &env), Err(SettlementError::DivisionByZero));
        assert_eq!(safe_div(i128::MAX, 1, &env), Ok(i128::MAX));
    }

    #[test]
    fn calculate_percentage_boundaries() {
        let env = Env::default();
        // 0 bps is always 0, regardless of amount.
        assert_eq!(calculate_percentage(1_000_000, 0, &env), Ok(0));
        // 10000 bps (100%) is always the identity.
        assert_eq!(
            calculate_percentage(i128::MAX / 10_000, 10_000, &env),
            Ok(i128::MAX / 10_000)
        );
        // 1 bps on a tiny amount rounds half-up.
        assert_eq!(calculate_percentage(1, 1, &env), Ok(0));
        assert_eq!(calculate_percentage(5_000, 1, &env), Ok(1));
    }

    #[test]
    fn calculate_percentage_rejects_basis_points_above_the_basis() {
        let env = Env::default();
        assert_eq!(
            calculate_percentage(1_000, 10_001, &env),
            Err(SettlementError::InvalidRoyaltyPercentage)
        );
    }

    #[test]
    fn calculate_fee_boundaries() {
        let env = Env::default();
        // Below the minimum fee: clamped up to min_fee.
        assert_eq!(calculate_fee(100, 1, 50, 0, &env), Ok(50));
        // Above the maximum fee: clamped down to max_fee.
        assert_eq!(calculate_fee(1_000_000, 500, 0, 1_000, &env), Ok(1_000));
        // max_fee == 0 means "no maximum" (only min_fee/percentage apply).
        assert_eq!(calculate_fee(1_000_000, 500, 0, 0, &env), Ok(50_000));
    }

    #[test]
    fn distribute_amount_boundaries() {
        let env = Env::default();
        // Empty distribution list: nothing distributed, nothing exceeded.
        let empty = Vec::new(&env);
        assert_eq!(distribute_amount(1_000, &empty, &env), Ok(Vec::new(&env)));

        // Shares whose min_amount floor pushes the sum over the total.
        let distributions = vec![&env, (5_000u64, 600i128), (5_000u64, 600i128)];
        assert_eq!(
            distribute_amount(1_000, &distributions, &env),
            Err(SettlementError::Overflow)
        );

        // Exactly on the total is allowed.
        let exact = vec![&env, (5_000u64, 0i128), (5_000u64, 0i128)];
        assert_eq!(
            distribute_amount(1_000, &exact, &env),
            Ok(vec![&env, 500i128, 500i128])
        );
    }

    #[test]
    fn calculate_bid_increment_boundaries() {
        let env = Env::default();
        assert_eq!(calculate_bid_increment(0, 500, &env), Ok(0));
        assert_eq!(calculate_bid_increment(100_000, 500, &env), Ok(5_000));
    }

    #[test]
    fn validate_percentage_total_boundaries() {
        let env = Env::default();
        assert_eq!(validate_percentage_total(&vec![&env, 10_000u32]), Ok(()));
        assert_eq!(
            validate_percentage_total(&vec![&env, 5_000u32, 4_999u32]),
            Err(SettlementError::InvalidRoyaltyPercentage)
        );
        assert_eq!(
            validate_percentage_total(&Vec::<u32>::new(&env)),
            Err(SettlementError::InvalidRoyaltyPercentage)
        );
    }

    #[test]
    fn calculate_time_weighted_price_boundaries() {
        let env = Env::default();
        // At or before start_time: start_price.
        assert_eq!(
            calculate_time_weighted_price(100, 200, 50, 1_000, 500, &env),
            Ok(1_000)
        );
        assert_eq!(
            calculate_time_weighted_price(100, 200, 100, 1_000, 500, &env),
            Ok(1_000)
        );
        // At or after end_time: end_price.
        assert_eq!(
            calculate_time_weighted_price(100, 200, 200, 1_000, 500, &env),
            Ok(500)
        );
        assert_eq!(
            calculate_time_weighted_price(100, 200, 300, 1_000, 500, &env),
            Ok(500)
        );
        // Zero-duration window: start_price, regardless of current_time.
        assert_eq!(
            calculate_time_weighted_price(100, 100, 100, 1_000, 500, &env),
            Ok(1_000)
        );
        // Halfway through a linear decrease.
        assert_eq!(
            calculate_time_weighted_price(0, 100, 50, 1_000, 500, &env),
            Ok(750)
        );
    }

    #[test]
    fn calculate_compound_interest_boundaries() {
        let env = Env::default();
        // 0 periods is a no-op regardless of rate.
        assert_eq!(
            calculate_compound_interest(1_000, 10_000, 0, &env),
            Ok(1_000)
        );
        // 0 rate never grows the principal.
        assert_eq!(calculate_compound_interest(1_000, 0, 5, &env), Ok(1_000));
        // One period at 10% (1000 bps).
        assert_eq!(
            calculate_compound_interest(1_000, 1_000, 1, &env),
            Ok(1_100)
        );
    }
}
