# NFTopia Soroban Contracts

## Transaction contract boundary

The contract is a lifecycle/audit coordinator, not the executor for backend
marketplace operations. See the monorepo's
[`transaction architecture decision`](../docs/transaction-architecture.md)
for the current responsibility boundary and client guidance.
**Stellar Smart-Contract Workspace**

![Rust](https://img.shields.io/badge/Rust-Contracts-b7410e)
![Soroban](https://img.shields.io/badge/Soroban-SDK%2023-0f766e)
![WASM](https://img.shields.io/badge/WASM-Build%20Target-334155)
![Stellar](https://img.shields.io/badge/Stellar-Testnet%20%2F%20Mainnet-111827)

NFTopia Soroban Contracts is the on-chain workspace for collection creation, marketplace settlement, and transaction orchestration on Stellar. It is organized as a Cargo workspace with multiple contract packages under `contracts/`, plus helper scripts for deployment and verification.

## 🌟 Key Features

- **Multi-package workspace** using a shared Soroban SDK dependency
- **Collection factory contract** for creating and tracking NFT collections
- **Marketplace settlement package** with royalties, fees, disputes, and security helpers
- **Transaction contract package** for execution, recovery, validation, and storage flows
- **Deployment helper scripts** for installing and initializing the collection factory

## 📋 Table of Contents

1. [Workspace Architecture](#-workspace-architecture)
2. [Contract Packages](#-contract-packages)
3. [Prerequisites](#-prerequisites)
4. [Build and Test](#-build-and-test)
5. [Deploy and Verify](#-deploy-and-verify)
6. [Project Structure](#-project-structure)
7. [Security Notes](#-security-notes)
8. [Repository Notes](#-repository-notes)

## 🏗️ Workspace Architecture

```text
┌──────────────────────────────────────────────────────────────────┐
│                    NFTopia Soroban Workspace                    │
├──────────────────────────────────────────────────────────────────┤
│ Cargo workspace root                                            │
│  resolver = "2"                                                 │
│  members = contracts/*                                          │
├──────────────────────────────────────────────────────────────────┤
│ Contract packages                                                │
│  collection_factory      marketplace_settlement                 │
│  transaction_contract    nft_contract                           │
├──────────────────────────────────────────────────────────────────┤
│ Scripts                                                          │
│  deploy_all.sh            verify_contract.sh                    │
│  deploy_factory.sh        verify_deployments.sh                 │
└──────────────────────────────────────────────────────────────────┘
```

## 🧩 Contract Packages

| Package | What it contains |
| --- | --- |
| `collection_factory` | Factory, collection module, storage, events, error and types modules for collection deployment and tracking |
| `marketplace_settlement` | Settlement core, atomic swap, auction engine, dispute resolution, royalty distribution, fee management, storage, utility, and security modules |
| `transaction_contract` | Transaction core, execution engine, dependency resolution, signature management, recovery, storage, and security helpers |
| `nft_contract` | Present in the workspace but currently scaffolded compared with the other packages |

The NFT contract's paginated `tokens_of_owner` query and cursor semantics are documented in [`docs/nft-owner-query.md`](docs/nft-owner-query.md).

## 🧰 Prerequisites

- Rust toolchain
- `wasm32-unknown-unknown` target
- Soroban CLI
- A configured Soroban identity for deployment

Typical setup:

```bash
rustup target add wasm32-unknown-unknown
cargo install --locked stellar-cli
```

## 🏗️ Build and Test

Build the full workspace:

```bash
cd nftopia-stellar
cargo build --workspace
```

Build a specific package for release WASM output:

```bash
cargo build --target wasm32-unknown-unknown --release --package collection_factory
```

Run tests:

```bash
cargo test --workspace
```

The workspace root also defines an optimized `release` profile and a `release-with-logs` profile for debugging.

## 🚀 Deploy and Verify

### Deploy all contracts and wire cross-contract dependencies

```bash
cd nftopia-stellar
chmod +x scripts/deploy_all.sh
NETWORK=testnet SOURCE=secret ./scripts/deploy_all.sh
```

`deploy_all.sh` builds and deploys all four contracts, then **wires**
`marketplace_settlement` to the freshly deployed `nft_contract` address (and
optionally to token / XLM SACs), and **verifies** the wiring by reading the
configured addresses back from the contract. The full cross-contract dependency
graph, environment variables, and troubleshooting notes live in
[`docs/deployment-wiring.md`](docs/deployment-wiring.md).

### Deploy the collection factory

```bash
cd nftopia-stellar
chmod +x scripts/deploy_factory.sh
NETWORK=testnet SOURCE=secret ./scripts/deploy_factory.sh
```

What the script does:

1. builds `collection_factory` for the WASM target
2. optionally loads values from `.env`
3. installs the WASM with Soroban CLI
4. deploys a contract instance
5. invokes `initialize` with the configured identity as admin

### Verify a deployed contract

```bash
chmod +x scripts/verify_contract.sh
NETWORK=testnet SOURCE=secret ./scripts/verify_contract.sh <CONTRACT_ID>
```

The verification script currently checks the deployed factory by invoking `get_collection_count`.

## 📁 Project Structure

```text
nftopia-stellar/
├── contracts/
│   ├── collection_factory/
│   │   └── src/               # factory, collection, storage, events, tests
│   ├── marketplace_settlement/
│   │   └── src/               # settlement, royalties, disputes, security
│   ├── transaction_contract/
│   │   └── src/               # transaction execution, storage, recovery
│   └── nft_contract/          # scaffold-level NFT package
├── scripts/
│   ├── deploy_factory.sh
│   └── verify_contract.sh
└── Cargo.toml                 # workspace root and shared release profiles
```

## 🔐 Security Notes

The contract workspace already includes several explicit security-oriented modules, especially inside `marketplace_settlement` and `transaction_contract`:

- reentrancy guard helpers
- front-running protection modules
- dispute resolution support
- fee and royalty distribution logic
- validation, resource guarding, and recovery helpers

Those modules are worth preserving as first-class documentation targets when the contracts mature further.

Internal review and tests are not a substitute for an independent audit. [`docs/security-audit-tracking.md`](docs/security-audit-tracking.md) tracks engaging a third-party Soroban-specialized auditor for `marketplace_settlement` and `nft_contract`, the remediation process for findings, and the hard gate: **no mainnet deployment until that audit is complete and every critical/high finding is remediated.**

To report a vulnerability privately, please follow [`SECURITY.md`](SECURITY.md) rather than opening a public GitHub issue.

### Dependency vulnerability scanning (#804)

These contracts hold escrowed funds, so a vulnerable transitive dependency (serialization, crypto, arithmetic) needs to be caught before release. CI's `dependency-audit` job (`.github/workflows/nftopia-stellar.yml`) runs [`cargo audit`](https://github.com/rustsec/rustsec) against `Cargo.lock` on every push/PR touching `nftopia-stellar/`, plus a standalone weekly run (`schedule: cron '0 6 * * 1'`) so a newly-published advisory against otherwise-unchanged dependencies is still caught.

Run it locally the same way CI does:

```bash
cd nftopia-stellar
cargo install cargo-audit --locked   # once per machine
cargo audit
```

Accepted advisories live in [`.cargo/audit.toml`](.cargo/audit.toml) under `[advisories].ignore`, picked up automatically by `cargo audit` — so a local run and CI never disagree about what's silenced. `cargo audit` only fails the build on an actual *vulnerability*; its "unmaintained"/"unsound"/"yanked" informational warnings print but don't fail CI, so only real vulnerabilities belong in `ignore`.

**To triage a new advisory CI reports:**

1. Run `cargo tree -i <crate>` to find which of this workspace's direct dependencies pulls it in, and whether it's reachable from this workspace's own code or is purely internal to a dependency (e.g. the Soroban SDK's own host-side crypto, or a build-time-only tool).
2. If a non-breaking upgrade fixes it, bump the dependency (or the SDK, if it's transitive through `soroban-sdk`) and re-run `cargo audit` to confirm the id is gone.
3. If no such upgrade exists yet, add the advisory id to `.cargo/audit.toml`'s `ignore` list with a comment explaining what pulls it in, why it isn't reachable from/exploitable in this workspace's own code, and that it's accepted until a fix ships.
4. Re-run `cargo audit` after any `soroban-sdk` (or other affected dependency) upgrade and drop any ignored id it no longer reports — don't let a fixed advisory stay silently ignored.

### Code coverage reporting (#805)

CI's `coverage` job (`.github/workflows/nftopia-stellar.yml`) runs [`cargo-llvm-cov`](https://github.com/taiki-e/cargo-llvm-cov) across the workspace on every push/PR touching `nftopia-stellar/`. It:

- Produces an lcov report (`lcov.info`) and an HTML report (`target/llvm-cov/html`), both uploaded as the `coverage-report` workflow artifact.
- Posts a per-contract line/branch coverage summary (one table per contract crate, via `cargo llvm-cov -p <crate>`) to the job summary, so reviewers can see coverage without downloading the artifact.
- Excludes each contract's dedicated test-module files (`test.rs`, `test_access_control.rs`, `test_state_machine.rs`) from the totals via `--ignore-filename-regex`.

Run it locally the same way CI does:

```bash
cd nftopia-stellar
rustup component add llvm-tools-preview   # once per toolchain
cargo install cargo-llvm-cov --locked     # once per machine
cargo llvm-cov --workspace --html --ignore-filename-regex '/(test|test_access_control|test_state_machine)\.rs$'
```

**Current status: baseline only, not a merge gate.** The job does not pass `--fail-under-lines`/`--fail-under-regions`, so a coverage drop will not fail CI yet. This is intentional while the baseline stabilizes across all four contracts.

**Known limitation:** inline `#[cfg(test)] mod tests` blocks that live in the same file as production code (e.g. `nft_contract/src/lib.rs`, `marketplace_settlement/src/utils/math_utils.rs`) cannot be excluded by `--ignore-filename-regex`, since that flag matches whole files, not modules within them. Only the dedicated, file-level test modules listed above are excluded. `cargo-llvm-cov` supports excluding inline modules via `#[cfg_attr(coverage_nightly, coverage(off))]` on nightly — adopting that (and the matching `cfg(coverage, coverage_nightly)` lint allowlist in each contract's `Cargo.toml`) is tracked as a follow-up rather than done here, since it requires a nightly-only attribute in otherwise-stable contract code.

**Plan for enforcing a minimum threshold:** once the per-contract baseline numbers from a few CI runs are known, add `--fail-under-lines <N>` (and optionally `--fail-under-regions <N>`) to the workspace-wide `cargo llvm-cov` invocation in the `coverage` job, set a few points below the then-current total so normal refactors don't trip it, and ratchet it up over time as coverage improves. Track that follow-up as its own issue rather than silently flipping it on here.

## 📌 Repository Notes

- `nft_contract` is not yet as developed as the other packages and should be documented as scaffolded.
- The helper scripts are currently centered on the collection factory flow, not the entire workspace.
- If you standardize deployment further, this README should be expanded with environment conventions and per-contract invocation examples.
