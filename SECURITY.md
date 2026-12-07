# Security Policy

## Scope

This security policy covers the RADEMA monorepo:

| Component | Path | Criticality |
| :--- | :--- | :--- |
| **`RademaVault` v2 Smart Contract** | `contracts/contracts/RademaVault.sol` | High — holds native `HYPE` reward reserves and staked `$RDMA` |
| **Quant & Settlement Engine** | `packages/engine/` | High — deterministic `RademaDSL v2` parser, out-of-sample simulator, Merkle payout tree |
| **Live Arena API & Auth Layer** | `apps/web/src/app/api/`, `apps/web/src/lib/runtime/` | Medium — EIP-191 SIWE sessions, rate limits, strategy confidentiality, Postgres persistence |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected smart contract, settlement, authentication, or private-strategy leakage vulnerabilities.

Instead, report privately through **GitHub Private Vulnerability Reporting (Security Advisories)** on this repository:

- Navigate to **Security → Advisories → Report a vulnerability** at `https://github.com/Radema-Labs/radema/security/advisories/new`.

Include:
1. Affected file(s), function(s), or API route(s).
2. Minimal reproduction steps or failing Hardhat / Vitest test case.
3. Impact assessment (fund loss, solvency drift, strategy leakage, auth bypass, or DoS).

We target an initial acknowledgment within **48 hours** and coordinated disclosure once a fix is verified.

## Verified Mainnet Deployment (Elysium L2 · Chain ID 99901)

- **`RademaVault v2` (Source Verified, Immutable & `configLocked = true`):** [`0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f`](https://elysium.kinetiq.xyz/explorer/address/0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f#code) (Block `18711827` · `18,672` bytes · Tx [`0x6d23...77a5`](https://elysium.kinetiq.xyz/explorer/tx/0x6d2307c0d4844c44f6941d7859ef0b040fbdddef988c251ea83eda715cfc77a5))
- **`$RDMA` Token (Elysium Mainnet · Montra):** [`0x8df2ca4614E00F598833ea486cC9040d4ffcc774`](https://elysium.kinetiq.xyz/explorer/address/0x8df2ca4614E00F598833ea486cC9040d4ffcc774) (Block `19552147` · Tx [`0xc169...d7c8`](https://elysium.kinetiq.xyz/explorer/tx/0xc1690b50b86c4494b19ebfc74ef7edffa553d0c809e954c33de2a9757dabd7c8))
- **Montra `FeeSplitter` (`70/30` Immutable):** [`0x68afb881c76cd0b1df8623b99faa140f6f13e238`](https://elysium.kinetiq.xyz/explorer/address/0x68afb881c76cd0b1df8623b99faa140f6f13e238) (`7000 bps` Vault / `3000 bps` Treasury · Native `HYPE`)
- **3-Wallet OPSEC Separation:** Owner (`0x3C39...9a3E`) ≠ Hot Keeper (`0x67ab...33C8`) ≠ Team Treasury (`0xedC8...b8df`).

## Core On-Chain Safety Guarantees (`RademaVault.sol`)

- **Zero Admin Custody:** No owner `withdraw`, `sweep`, `drain`, `rescue`, `pause`, `upgrade`, or `delegatecall` functions exist.
- **Disjoint 3-Bucket Native `HYPE` Accounting:** `accountedArenaReserve + passivePoolReserved + totalUnclaimedAllocated == address(this).balance` (with any unallocated direct inflows captured atomically on the next sync).
- **Walk-Away Passive Stream:** `30%` of vault native `HYPE` inflows stream on-chain to `$RDMA` stakers over 6 hours (`claimPassiveYield()`) with zero keeper dependency.
- **1-Hour Optimistic Veto Window:** Every non-zero settled epoch waits `OPTIMISTIC_CLAIM_DELAY` (`3600s`) before claims open; owner-only `vetoUnclaimedEpoch(epochId)` can cancel a rogue epoch strictly before `claimableAt`, returning 100% of allocated `HYPE` to the arena reserve while revoking the compromised keeper in 1 block.
- **24-Hour Keeper Timelock:** Installing any new keeper requires `Ownable2Step` ownership plus a 24-hour `KEEPER_TIMELOCK` delay.

## Audit Status & Detailed Threat Model

See [`docs/SECURITY_REVIEW.md`](./docs/SECURITY_REVIEW.md) for the full smart contract threat model, on-chain invariant matrix, internal adversarial review patch log, external API/backend dependency audit, and reproducible verification commands.

> **Transparency Note:** RADEMA has completed multi-layer internal adversarial red-team security reviews (including a 10-commit Pre-Launch Hardening & Independent Verification pass) backed by **190 automated tests** (`29` Solidity + `72` Engine + `89` Web) running publicly on GitHub Actions CI. An independent third-party smart contract audit is planned post-launch and has not yet been performed.
