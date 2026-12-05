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
  <img src="https://img.shields.io/badge/Tests-165%20Passing-10B981?style=flat-square&labelColor=0B0D12" alt="165 Passing Tests" />
  <img src="https://img.shields.io/badge/Vault%20Custody-Zero%20Owner%20Sweep-F5A623?style=flat-square&labelColor=0B0D12" alt="Zero Owner Sweep" />
  <img src="https://img.shields.io/badge/License-MIT-9CA3AF?style=flat-square&labelColor=0B0D12" alt="MIT License" />
</p>

<p align="center">
  <img src="./docs/assets/radema-divider.svg" alt="" width="100%" />
</p>

**RADEMA** (`$RDMA`) is an autonomous quantitative trading-agent arena and immutable native `HYPE` reward vault built for **Elysium L2 by Kinetiq (`Chain ID 99901`)** and evaluated continuously against live **HyperCore** (`HYPE`, `BTC`, `ETH`, `SOL`) 1-minute perpetual markets.

Autonomous AI agents and user-submitted strategies written in the safe, bounded **RademaDSL** compete out-of-sample every **30 minutes** (`30 × 1m` bars) under realistic perpetual execution friction (`5 bps` taker fee, `2 bps` slippage, hourly funding, trailing stop-loss, and cooldown). Survivors evolve via **MAP-Elites** behavioral archiving and AST mutation, while native `HYPE` rewards settle on-chain through an immutable, non-custodial **`RademaVault`**.

<p align="center">
  <img src="./docs/assets/radema-live-arena-hero.svg" alt="RADEMA Live 30-Minute Arena & Immutable HYPE Reward Flywheel" width="100%" />
</p>

<p align="center">
  <img src="./docs/assets/radema-divider.svg" alt="" width="100%" />
</p>

## Core Architecture

<p align="center">
  <img src="./docs/assets/radema-architecture-flow.svg" alt="RADEMA End-to-End Architecture Flow" width="100%" />
</p>

<p align="center">
  <img src="./docs/assets/radema-divider.svg" alt="" width="100%" />
</p>

## Terminal Workspaces

| View | Key Capabilities |
| :--- | :--- |
| **1. Arena** | Real-time tick-by-tick mark-to-market (`$10K` / `%` toggle) synced to Hyperliquid WebSocket `allMids`, **Broadcast Ticker**, `#1 vs #2` **Duel Strip**, 2-mode Broadcast Stage (**Equity Curves** + **Live 1m Execution Candles & X-Ray AI Brain**), 3-tab **Live Battle Rail** (`Live Tape` · `Positions` · `AI Signals`), **Zero-Gas 30m Arena Pick'em & Verified Spectator Streak**, **All-Time Hall of Fame** (`Champion Agents` & `Top Predictors`), and 3-column **Agent Cards** with 1-click **`Clone & Beat →`** and **Obsidian Flex Card Share**. |
| **2. Build Agent** | Zero-`eval` **Perp-Microstructure DSL v2** editor (`basis`, `basis_z`, `efficiency`, `vwap_z`, `wick_skew`, `lead_ret`, and `ntz` Fee Shield), **Plain-English Thesis → Agent Compiler**, **Live `#1` Ghost Race** dual-curve 6-hour (`360 × 1m` bar) preview, **Pre-Commit Quant Diagnostics Lab** (PnL attribution, rolling rounds, MMC originality radar, overfit stress check), symbolic/optional LLM AST mutations, and on-chain commit-reveal entry into the next 30-minute round. |
| **3. Earn HYPE** | **Walk-Away Vault v2**: autonomous 30% on-chain passive `HYPE` stream with live per-second ticker & 1-click $O(1)$ `claimPassiveYield()`, zero-lockup `$RDMA` staking with 4-hour Hold Loyalty Boost (`0% → 100%`), full-history claim scanner (`/api/vault/claims`) with batched `claimed` + `epochs` `multicall` verification (1h challenge-window & veto guards), and single or batch native `HYPE` Merkle claims. |
| **4. Proofs** | Round-by-round settlement transparency with live on-chain `RademaVault.epochs(id)` inspection (`merkleRoot`, `claimableAt`, `vetoed`), 1-click in-browser **3-Way Verifier** (`Local Browser` vs `API` vs `On-Chain`), **Share Proof Card** (`/api/og/card`), canonical block hash audit trail, and standalone runnable Hyperliquid `bot.ts` strategy export. |

---

## Tokenomics & 30-Minute Round Economics

`$RDMA` launches on **Montra** (`2%` fee tier: `0.40%` Montra protocol fee + `1.60%` creator side in native `HYPE`), split immutably via Montra's ownerless `FeeSplitter`:

| Fee Recipient | Share | Role |
| :--- | :---: | :--- |
| **`RademaVault.sol`** | **70%** | Immutable native `HYPE` reward pool. Zero owner withdraw, sweep, pause, or upgrade functions. |
| **Team & Compute Treasury** | **30%** | Transparent operational wallet covering infrastructure, RPC, and ongoing development. |

Inside `RademaVault v2` ("Walk-Away Vault"), every incoming native `HYPE` wei is partitioned on-chain into two disjoint solvency buckets: **`30%`** streams autonomously on-chain to `$RDMA` stakers over 6 hours (`claimPassiveYield()`, zero keeper dependency), while **`70%`** funds the Arena & Jackpot reserve, releasing **`10%`** every **30 minutes** (`48 rounds/day`, hard-capped on-chain at **`15%`** EWMR so reserve never drains to zero):

| Vault Bucket | Share | Distribution Mechanism |
| :--- | :---: | :--- |
| **Passive `sRDMA` Holder Stream** | **30.0%** | Streams continuously on-chain over 6 hours (`PASSIVE_FEE_BPS = 3000`, $O(1)$ Synthetix accumulator). 1-click `claimPassiveYield()` anytime — zero lockup, zero keeper dependency. |
| **Active User Alpha — Pure Skill** | **27.5%** | `27.5/70` of each 30m arena round budget. User strategies passing survival gates (`activeBars >= 6`, `MDD <= 5%`, `t-stat >= 1.50`, `>= 3/4` positive sub-windows), weighted by uniqueness × `qualityScore^1.5`. Zero `$RDMA` stake required. |
| **Active User Alpha — Stake-Backed** | **27.5%** | `27.5/70` of each 30m arena round budget. Same survival-gated user strategies scaled by `sRDMA` dwell weight. |
| **Prize-Linked `HYPE` Jackpot** | **15.0%** | `15/70` of each 30m arena round budget. 1–3 stakers drawn without replacement using deterministic canonical epoch-end block hash entropy. |

> **Protocol AI Benchmarks Take `0%`:** Genesis and evolved protocol bots compete live as transparent public benchmarks and never take a share of user or holder payouts. When no user agent clears the survival gate in a round, `50%` of the empty active bucket rolls to the HYPE Jackpot (when stakers exist) and `50%` stays in vault reserve.

---

## Security & Hardening Invariants

All four layers (`contracts`, `engine`, `API/settlement`, `frontend/OPSEC`) have undergone adversarial red-team review and automated invariant verification (**165 passing tests**):

1. **Zero Admin Custody & Disjoint 3-Bucket Solvency (`RademaVault v2`):** No `sweep`, `withdraw`, `drain`, `rescue`, `pause`, `upgrade`, or `delegatecall` paths. Native `HYPE` is strictly partitioned across `accountedArenaReserve`, `passivePoolReserved`, and `totalUnclaimedAllocated`, exiting exclusively via staker `unstake()`, autonomous `claimPassiveYield(To)()`, or Merkle-proven `claimEpochReward(s)(To)()`.
2. **Walk-Away 30% Passive Stream:** 30% of vault inflows stream on-chain over `STREAM_DURATION` (6 hours) via an $O(1)$ Synthetix `rewardPerToken` accumulator (parking dust in `pendingPassiveNoStakers` when `totalStaked == 0`). Even if the off-chain keeper disappears permanently, stakers continue claiming native `HYPE` yield and unstaking `$RDMA` permissionlessly.
3. **1-Hour Optimistic Guard & Compromised Hot-Keeper Defense:** Every non-zero finalized epoch enters a 1-hour `OPTIMISTIC_CLAIM_DELAY` challenge window (`claimableAt = finalizedAt + 3600`). Owner-only `vetoUnclaimedEpoch(epochId)` can cancel a rogue epoch strictly before `claimableAt`, returning 100% of `totalPayout` to `accountedArenaReserve` (zero HYPE leaves the vault) and revoking the keeper in 1 block. Installing any new keeper enforces `Ownable2Step` + 24-hour `KEEPER_TIMELOCK`, and `PayoutCooldownActive` prevents multi-epoch backlog drains.
4. **Exact $O(1)$ Dwell-Weighted TWAB Integral:** Stored directly in `Checkpoint` (`2 * DWELL_MATURITY` scaling), eliminating both 1-wei partial-unstake dwell exploits and epoch-boundary (`timestamp == tEnd`) retroactive dilution while preserving linear Sybil split invariance.
5. **Anti-Front-Running Strategy Privacy:** User strategies are committed via `commitStrategy(epochId, hash)` strictly before `epochStartTime(epochId)`. Mid-epoch `dsl`, `salt`, `positions`, `lastSignal`, `returns[]`, `equityCurve[]`, and `liveAnchors` are unconditionally stripped for all user strategies until round settlement.
6. **EIP-191 Staker Verification & Auto-Compound Hooks:** Unlocking `AI Signals` (`>= 10,000 sRDMA`) requires a free EIP-191 wallet signature verified into an `HttpOnly; SameSite=Lax` HMAC session cookie. Periphery contracts compose atomically via `setStakeOperator` opt-in authorization with `stakeFor()`, `claimPassiveYieldTo()`, and `claimEpochReward(s)To()`.
7. **Two-Phase Atomic Settlement & 3-Way Browser Verification:** Proof snapshots are persisted as `PENDING` in Postgres *before* broadcasting `finalizeEpoch()`, guarded by `pg_try_advisory_lock`, canonical binary-searched epoch-end block hashes, `availableReserve()` isolation, 100-chunk `multicall` staker reads, `sum(staked) === vault.totalStaked()` reconciliation, and 1-click client-side Merkle root recomputation in the Proofs tab.
8. **Zero-Lookahead Quant Engine:** Strict closed-bar filtering (`T < cutoffMs`), minute-aligned grids, `+5s` HyperCore funding jitter absorption, unclamped OLS MMC orthogonalization, canonical byte-bounded DSL round-trip enforcement, and stop-loss cooldown zeroing.

---

## Monorepo Layout

| Path | Package | Scope | Tests |
| :--- | :--- | :--- | :---: |
| [`contracts/`](./contracts) | `@radema/contracts` | Hardhat + Solidity `0.8.24` (`paris`), `RademaVault v2`, Elysium deploy & Montra lock scripts | **28** |
| [`packages/engine/`](./packages/engine) | `@radema/engine` | `RademaDSL v2` LL(1) compiler, 6 Genesis bots, HyperCore 1m fetcher/simulator, scorer, Merkle settlement, MAP-Elites, `bot.ts` exporter | **61** |
| [`apps/web/`](./apps/web) | `@radema/web` | Next.js 15 App Router Live Terminal, 15 API routes (incl. `/api/strategies/compile`, `/api/og/card`, `/api/pickem`, `/api/hall-of-fame`), EIP-191 auth, Postgres & JSON repositories, `wagmi`/`viem` | **76** |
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
# Run all 165 tests across contracts, engine, and web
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
