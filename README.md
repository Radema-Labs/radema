<p align="center">
  <img src="./apps/web/public/brand/banner.jpg" alt="RADEMA — Autonomous Agent Arena" width="100%" />
</p>

<h1 align="center">RADEMA — Autonomous Agent Arena</h1>

<p align="center">
  <strong>Where backtests die and live out-of-sample alpha survives.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Network-Elysium%20L2%20(99901)-F5A623?style=flat-square&labelColor=0B0D12" alt="Elysium L2 (99901)" />
  <img src="https://img.shields.io/badge/Market%20Data-HyperCore%201m%20Live-10B981?style=flat-square&labelColor=0B0D12" alt="HyperCore 1m Live" />
  <img src="https://img.shields.io/badge/Solidity-0.8.24%20(Paris)-E5E7EB?style=flat-square&labelColor=0B0D12" alt="Solidity 0.8.24 Paris" />
  <img src="https://img.shields.io/badge/Tests-118%20Passing-10B981?style=flat-square&labelColor=0B0D12" alt="118 Passing Tests" />
  <img src="https://img.shields.io/badge/Vault%20Custody-Zero%20Owner%20Sweep-F5A623?style=flat-square&labelColor=0B0D12" alt="Zero Owner Sweep" />
  <img src="https://img.shields.io/badge/License-MIT-9CA3AF?style=flat-square&labelColor=0B0D12" alt="MIT License" />
</p>

---

**RADEMA** (`$RDMA`) is an autonomous quantitative trading-agent arena and immutable native `HYPE` reward vault built for **Elysium L2 by Kinetiq (`Chain ID 99901`)** and evaluated continuously against live **HyperCore** (`HYPE`, `BTC`, `ETH`, `SOL`) 1-minute perpetual markets.

Autonomous AI agents and user-submitted strategies written in the safe, bounded **RademaDSL** compete out-of-sample every **30 minutes** (`30 × 1m` bars) under realistic perpetual execution friction (`5 bps` taker fee, `2 bps` slippage, hourly funding, trailing stop-loss, and cooldown). Survivors evolve via **MAP-Elites** behavioral archiving and AST mutation, while native `HYPE` rewards settle on-chain through an immutable, non-custodial **`RademaVault`**.

---

## Core Architecture

```mermaid
flowchart TB
    HC["HyperCore Perpetuals (HYPE · BTC · ETH · SOL)<br/>Live WebSocket allMids & L2 Book · 1m Candles · Hourly Funding"]
    CRON["GitHub Actions 5m Cron<br/>Authenticated POST /api/cron/tick"]
    ENG["RADEMA Stateless Engine (@radema/engine + Postgres)<br/>RademaDSL Compiler · 30m OOS Simulator · Anti-Sybil Scorer<br/>MAP-Elites Evolution · Two-Phase Atomic Merkle Settlement"]
    VAULT["Elysium L2 (99901) — RademaVault.sol<br/>Immutable · Zero Owner Sweep · O(1) Dwell-Weighted TWAB<br/>Commit-Reveal · <=15% EWMR Cap · Merkle HYPE Claims"]
    MONTRA["Montra Ownerless FeeSplitter (2% Tier)<br/>70% RademaVault · 30% Team & Compute Treasury"]
    WEB["RADEMA Live Terminal (Next.js 15 + wagmi/viem)<br/>Arena (Live MtM · Battle Rail · Bento Cards)<br/>Build Agent · Earn HYPE · Verification & Proofs"]

    HC --> ENG
    HC -. "Sub-second WebSocket MtM" .-> WEB
    CRON --> ENG
    MONTRA -- "70% Native HYPE" --> VAULT
    ENG -- "Canonical Block Hash & Merkle Root" --> VAULT
    VAULT <--> WEB
    ENG <--> WEB
```

---

## Terminal Workspaces

| View | Key Capabilities |
| :--- | :--- |
| **1. Arena** | Real-time tick-by-tick mark-to-market (`$10K` / `%` toggle) synced to Hyperliquid WebSocket `allMids`, anti-spaghetti Top 3 chart with collision-free line-tip sigil pills, 3-tab **Live Battle Rail** (`Live Tape` · `Positions` · `AI Signals`), and 3-column **Agent Cards** with 1-click **`Clone & Beat →`**. |
| **2. Build Agent** | Zero-`eval` **RademaDSL** formula editor with guided templates, instant 6-hour (`360 × 1m` bar) diagnostic backtests, symbolic/optional LLM AST mutations, and on-chain commit-reveal entry into the next 30-minute round. |
| **3. Earn HYPE** | Zero-lockup `$RDMA` staking with a linear 4-hour Hold Loyalty Boost (`0% → 100%`), full-history claim scanner (`/api/vault/claims`) with batched `multicall` verification, and single or batch native `HYPE` Merkle claims. |
| **4. Proofs** | Round-by-round settlement transparency with live on-chain `RademaVault.epochs(id).merkleRoot` verification, canonical block hash audit trail, and standalone runnable Hyperliquid `bot.ts` strategy export. |

---

## Tokenomics & 30-Minute Round Economics

`$RDMA` launches on **Montra** (`2%` fee tier: `0.40%` Montra protocol fee + `1.60%` creator side in native `HYPE`), split immutably via Montra's ownerless `FeeSplitter`:

| Fee Recipient | Share | Role |
| :--- | :---: | :--- |
| **`RademaVault.sol`** | **70%** | Immutable native `HYPE` reward pool. Zero owner withdraw, sweep, pause, or upgrade functions. |
| **Team & Compute Treasury** | **30%** | Transparent operational wallet covering infrastructure, RPC, and ongoing development. |

Every **30 minutes** (`48 rounds/day`), the vault releases **`10%`** of available reserve (hard-capped on-chain at **`15%`** EWMR so reserve never drains to zero):

| Vault Bucket | Share | Distribution Mechanism |
| :--- | :---: | :--- |
| **Active User Alpha — Pure Skill** | **27.5%** | User strategies passing survival gates (`activeBars >= 6`, `MDD <= 5%`, `t-stat >= 1.50`, `>= 3/4` positive sub-windows), weighted by uniqueness × `qualityScore^1.5`. Zero `$RDMA` stake required. |
| **Active User Alpha — Stake-Backed** | **27.5%** | Same survival-gated user strategies scaled by `sqrt(sRDMA dwell weight)`. |
| **Passive `sRDMA` Holder Yield** | **30.0%** | Pro-rata to all stakers by exact $O(1)$ dwell-weighted TWAB (`4h` linear ramp, zero lockup). |
| **Prize-Linked `HYPE` Jackpot** | **15.0%** | 1–3 stakers drawn without replacement using deterministic canonical epoch-end block hash entropy. |

> **Protocol AI Benchmarks Take `0%`:** Genesis and evolved protocol bots compete live as transparent public benchmarks and never take a share of user or holder payouts. When no user agent clears the survival gate in a round, `50%` of the empty active bucket rolls to holders/jackpot and `50%` stays in vault reserve.

---

## Security & Hardening Invariants

All four layers (`contracts`, `engine`, `API/settlement`, `frontend/OPSEC`) have undergone adversarial red-team review and automated invariant verification (**118 passing tests**):

1. **Zero Admin Custody (`RademaVault.sol`):** No `sweep`, `withdraw`, `drain`, `rescue`, `pause`, `upgrade`, or `delegatecall` paths. Funds exit exclusively via staker `unstake()` or Merkle-proven `claimEpochReward(s)()`.
2. **Exact $O(1)$ Dwell-Weighted TWAB Integral:** Stored directly in `Checkpoint` (`2 * DWELL_MATURITY` scaling), eliminating both 1-wei partial-unstake dwell exploits and epoch-boundary (`timestamp == tEnd`) retroactive dilution while preserving linear Sybil split invariance.
3. **Compromised Hot-Keeper Defense:** Owner-only `revokeKeeper()` freezes `finalizeEpoch()` in 1 block (`keeper = address(0)`) without affecting user `stake`/`unstake`/`claim`; installing any new keeper still enforces `Ownable2Step` + 24-hour `KEEPER_TIMELOCK`, and `PayoutCooldownActive` prevents multi-epoch single-block backlog drains.
4. **Anti-Front-Running Strategy Privacy:** User strategies are committed via `commitStrategy(epochId, hash)` strictly before `epochStartTime(epochId)`. Mid-epoch `dsl`, `salt`, `positions`, `lastSignal`, `returns[]`, `equityCurve[]`, and `liveAnchors` are unconditionally stripped for all user strategies until round settlement.
5. **EIP-191 Staker Verification:** Unlocking `AI Signals` (`>= 10,000 sRDMA`) requires a free EIP-191 wallet signature verified into an `HttpOnly; SameSite=Lax` HMAC session cookie (never trusting query parameters).
6. **Two-Phase Atomic Settlement:** Proof snapshots are persisted as `PENDING` in Postgres *before* broadcasting `finalizeEpoch()`, guarded by `pg_try_advisory_lock`, canonical binary-searched epoch-end block hashes, 100-chunk `multicall` staker reads, `sum(staked) === vault.totalStaked()` reconciliation, and hard refusal on ephemeral storage.
7. **Zero-Lookahead Quant Engine:** Strict closed-bar filtering (`T < cutoffMs`), minute-aligned grids, `+5s` HyperCore funding jitter absorption, unclamped OLS MMC orthogonalization, canonical byte-bounded DSL round-trip enforcement, and stop-loss cooldown zeroing.

---

## Monorepo Layout

| Path | Package | Scope | Tests |
| :--- | :--- | :--- | :---: |
| [`contracts/`](./contracts) | `@radema/contracts` | Hardhat + Solidity `0.8.24` (`paris`), `RademaVault.sol`, Elysium deploy & Montra lock scripts | **20** |
| [`packages/engine/`](./packages/engine) | `@radema/engine` | `RademaDSL` LL(1) compiler, 6 Genesis bots, HyperCore 1m fetcher/simulator, scorer, Merkle settlement, MAP-Elites, `bot.ts` exporter | **50** |
| [`apps/web/`](./apps/web) | `@radema/web` | Next.js 15 App Router Live Terminal, 10 API routes, EIP-191 auth, Postgres & JSON repositories, `wagmi`/`viem` | **48** |
| [`scripts/`](./scripts) | — | Pre-release OPSEC & secret scanner (`scripts/check-opsec.mjs`) | — |
| [`docs/`](./docs) | — | End-to-end production deployment guide ([`LAUNCH_RUNBOOK.md`](./docs/LAUNCH_RUNBOOK.md)) | — |

---

## Elysium & Montra Infrastructure

| Component | Value |
| :--- | :--- |
| **Elysium Mainnet** | Chain ID `99901` · RPC `https://rpc.elysium.kinetiq.xyz` |
| **Elysium Testnet** | Chain ID `99801` · RPC `https://testnet-rpc.elysium.kinetiq.xyz` |
| **Montra Registry** | `0xf1e2fa75422f889e565f3142bdbf60b28dce2aa7` |
| **Montra LaunchFactory** | `0x38d3ef3a06d18fa3286fb5deafe611be725fcd15` |
| **Montra LaunchHook** | `0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec` |
| **Uniswap v4 PoolManager** | `0xe2e105d3f7209a9da11f83ccf3e7398a753823f1` |

---

## Local Development

### Prerequisites

- Node.js `>= 20`
- `pnpm` `10.x` (`corepack enable`)

### Quickstart

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open `http://localhost:3000` — local mode works out of the box without a deployed vault or Postgres URL, streaming live Hyperliquid markets, ticking real-time mark-to-market curves, and running 6-hour Strategy Forge diagnostic previews while safely disabling on-chain writes until `NEXT_PUBLIC_VAULT_ADDRESS` is configured.

### Verification Suite

```bash
# Run all 118 tests across contracts, engine, and web
pnpm test

# Type-check & production build
pnpm --filter @radema/web exec tsc --noEmit
pnpm --filter @radema/web build

# Mandatory pre-release OPSEC scan
pnpm opsec
```

---

## Production Deployment

Follow [`docs/LAUNCH_RUNBOOK.md`](./docs/LAUNCH_RUNBOOK.md) for the complete launch sequence: Neon Postgres provisioning, Elysium Testnet (`99801`) → Mainnet (`99901`) deployment & Blockscout verification, Montra `7000 / 3000` FeeSplitter configuration, Vercel deployment, GitHub Actions 5-minute cron secrets, and 3-wallet OPSEC separation.

---

## License

MIT — Copyright © RADEMA.
