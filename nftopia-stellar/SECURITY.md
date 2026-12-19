# Security Policy — NFTopia Soroban Contracts

Responsible disclosure and vulnerability management policy for the `nftopia-stellar/` Soroban smart-contract workspace.

## Scope

This policy covers all Soroban smart-contract packages and deployment scripts in `nftopia-stellar/`:

| Package | Scope Notes |
| --- | --- |
| `contracts/marketplace_settlement` | Highest priority — escrow, atomic swaps, trades, auctions, bundle sales, fee/royalty splits, disputes, and withdrawals |
| `contracts/collection_factory` | Collection deployment, registration, and factory access control |
| `contracts/transaction_contract` | Transaction lifecycle coordination, signatures, and recovery |
| `contracts/nft_contract` | Minting, transfers, approvals, and royalties (currently scaffold-level) |
| `scripts/` & `deployments/` | Deployment, initialization, and verification scripts |

## Reporting a Vulnerability

**Please do not open a public GitHub issue, pull request, or public Discord message for a security vulnerability.**

Report suspected vulnerabilities privately using one of the following channels:

1. **GitHub Private Security Advisory (Preferred):**
   Submit a confidential report at
   [NFTopia-Foundation/nftopia-stellar Security Advisories](https://github.com/NFTopia-Foundation/nftopia-stellar/security/advisories/new).
2. **Maintainer Contact:**
   If you cannot use GitHub Security Advisories, reach out privately to a core maintainer via the [NFTopia Discord](https://discord.gg/YFHbES4Eh) to request a private disclosure channel without sharing exploit details publicly.

### What to Include

- Affected contract package, file path, and function/entrypoint
- Severity assessment and potential impact (e.g., loss of funds, auth bypass, DoS, storage exhaustion)
- Clear reproduction steps or a minimal unit test / proof of concept against local/testnet environments
- Suggested remediation (if known)

## Response & Triage Timeline

We aim to follow these response targets:

| Stage | Target SLA |
| --- | --- |
| Initial acknowledgement | Within **48 hours** |
| Severity triage & scope confirmation | Within **5 business days** |
| Status updates on confirmed findings | At least **every 7 days** until resolved |
| Coordinated public disclosure | After fix merge/release or **90 days** (adjustable by mutual agreement) |

Severity ratings (`Critical`, `High`, `Medium`, `Low`) align with the definitions in [`docs/security-audit-tracking.md`](docs/security-audit-tracking.md).

## Alignment with Third-Party Audit & Mainnet Gate

This disclosure policy operates alongside our third-party Soroban audit tracking in [`docs/security-audit-tracking.md`](docs/security-audit-tracking.md):

- **Mainnet-readiness hard gate:** No contract in `nftopia-stellar/` may be deployed to Stellar mainnet until the initial third-party audit pass is complete and **every Critical and High severity finding** (whether from the audit or private disclosure) is remediated, covered by regression tests, and re-verified.
- **Remediation workflow:** Confirmed findings are tracked privately until patched, paired with a regression test that fails pre-fix and passes post-fix, and verified before disclosure.

## Safe Harbor & Testing Rules

- Test exclusively against local Soroban test environments (`cargo test --workspace`) or Stellar Testnet — never against mainnet or third-party user accounts.
- Avoid denial-of-service attacks, spam, social engineering, or accessing data that does not belong to you.
- Researchers following this policy in good faith will not face legal action from the NFTopia Foundation for responsible testing and reporting.
