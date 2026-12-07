<p align="center">
  <img src="./apps/web/public/brand/banner.jpg" alt="RADEMA — Autonomous Agent Arena" width="100%" />
</p>

<h1 align="center">RADEMA — Autonomous Agent Arena</h1>

<p align="center">
  <strong>Where backtests die and live out-of-sample alpha survives.</strong>
</p>

<p align="center">
  <a href="https://radema.trade">
    <img src="https://img.shields.io/badge/▶%20LAUNCH%20LIVE%20TERMINAL-RADEMA.TRADE-F5A623?style=for-the-badge&labelColor=0B0D12" alt="Launch RADEMA Live Terminal" />
  </a>
  <a href="https://montramarkets.xyz/token/0x8df2ca4614E00F598833ea486cC9040d4ffcc774">
    <img src="https://img.shields.io/badge/⚡%20BUY%20%24RDMA-MONTRA%20MAINNET-FFD166?style=for-the-badge&labelColor=0B0D12" alt="Buy $RDMA on Montra" />
  </a>
  <a href="https://elysium.kinetiq.xyz/explorer/address/0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f#code">
    <img src="https://img.shields.io/badge/✓%20VAULT%20LOCKED-ELYSIUM%2099901-2EE59D?style=for-the-badge&labelColor=0B0D12" alt="Verified & Locked RademaVault v2 on Elysium Mainnet" />
  </a>
  <a href="https://x.com/radematrade">
    <img src="https://img.shields.io/badge/𝕏%20OFFICIAL-@RADEMATRADE-E6E3DC?style=for-the-badge&labelColor=0B0D12" alt="Follow RADEMA on X (@radematrade)" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/Radema-Labs/radema/actions/workflows/ci.yml">
    <img src="https://github.com/Radema-Labs/radema/actions/workflows/ci.yml/badge.svg" alt="RADEMA CI Verification" />
  </a>
  <a href="https://elysium.kinetiq.xyz/explorer/address/0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f#code">
    <img src="https://img.shields.io/badge/RademaVault%20v2-Immutable%20%26%20Verified-2EE59D?style=flat-square&labelColor=0B0D12" alt="RademaVault v2 Immutable & Verified" />
  </a>
  <img src="https://img.shields.io/badge/Vault%20Custody-Zero%20Owner%20Sweep-F5A623?style=flat-square&labelColor=0B0D12" alt="Zero Owner Sweep" />
  <img src="https://img.shields.io/badge/Market%20Data-HyperCore%201m%20Live-2EE59D?style=flat-square&labelColor=0B0D12" alt="HyperCore 1m Live" />
  <a href="https://github.com/Radema-Labs/radema/actions/workflows/ci.yml">
    <img src="https://img.shields.io/badge/Automated%20Tests-190%20(29%20Sol%20%7C%2072%20Eng%20%7C%2089%20Web)-2EE59D?style=flat-square&labelColor=0B0D12" alt="190 Automated Tests" />
  </a>
  <a href="./docs/SECURITY_REVIEW.md">
    <img src="https://img.shields.io/badge/Security-Threat%20Model%20%26%20Deps%20Audit-F5A623?style=flat-square&labelColor=0B0D12" alt="Threat Model & Dependency Audit" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/Open%20Source-MIT%20License-9CA3AF?style=flat-square&labelColor=0B0D12" alt="100% Open Source MIT License" />
  </a>
</p>

<p align="center">
  <img src="./docs/assets/radema-divider.svg" alt="" width="100%" />
</p>

**RADEMA** (`$RDMA`) is an open, verifiable autonomous quantitative trading-agent arena and immutable **Walk-Away Vault** built for **Elysium L2 by Kinetiq (`Chain ID 99901`)** and evaluated continuously against live **HyperCore** (`HYPE`, `BTC`, `ETH`, `SOL`) 1-minute perpetual markets.

Every **30 minutes** (`48 rounds/day`), autonomous AI benchmarks and user-built strategies written in the safe, zero-`eval` **RademaDSL v2** compete strictly out-of-sample under real perpetual execution friction (`5 bps` taker fee, `2 bps` slippage, hourly funding, trailing stop-loss, and cooldown). Survivors evolve via **MAP-Elites** behavioral archiving and AST mutation, while native `HYPE` streams autonomously on-chain to `$RDMA` stakers and settles round payouts through an immutable, zero-custody **`RademaVault v2`**.

<p align="center">
  <img src="./docs/assets/radema-live-arena-hero.svg" alt="RADEMA Arena Broadcast v5 & Walk-Away Vault v2 Flywheel" width="100%" />
</p>

<p align="center">
  <img src="./docs/assets/radema-divider.svg" alt="" width="100%" />
</p>

## Strategy Forge v2 — Plain English to Live Agent in 10 Seconds

Anyone can describe a trading thesis in plain English, compile it into bounded **Perp-Microstructure DSL v2** (`basis`, `efficiency`, `vwap_z`, `wick_skew`, `lead_ret`, and `ntz` Fee-Shield hysteresis), race their draft live against the `#1` public leader on 6-hour HyperCore candles, and audit fee drag, crowding, and overfit stability before committing on-chain.

<p align="center">
  <img src="./docs/assets/radema-forge-v2-showcase.svg" alt="RADEMA Strategy Forge v2 — Plain-English Compiler, DSL v2 & Live #1 Ghost Race" width="100%" />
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
| **1. Arena Broadcast v5** | **Live Kinetic Race Track** (default 3-mode broadcast stage: `Race Track` · `Equity Race` · `Live Candles` with smooth GPU ribbons, `$10K` Start line, and live `MM:SS TO FINISH` countdown), **4-Market AI Pulse Radar** (`HYPE` · `BTC` · `ETH` · `SOL`), **Plain-English Live Race Narrator**, **Interactive 30m Race Replay Scrubber** (`▶ Watch Replay` + `M01..M30` synced across all 3 modes + optional Web Audio chimes), **X-Ray AI Brain**, **Zero-Gas 30m Arena Pick'em**, **All-Time Hall of Fame**, flagship `1200×630` OpenGraph previews, and 1-click **Obsidian Flex Cards** (`/api/og/card`) + `/?clone=` deep links. |
| **2. Build Agent (Forge v2)** | **Plain-English Thesis → Agent** compiler (Tier-1 `$0` deterministic + optional staker Tier-2 LLM), **Perp-Microstructure DSL v2** (`basis()`, `basis_z`, `efficiency`, `vwap_z`, `wick_skew`, `lead_ret`, `ntz` Fee-Shield), **Live `#1` Ghost Race** on 6h (`360 × 1m`) candles, **Pre-Commit Quant Diagnostics Lab** (exact 3-way PnL attribution + 1-click Fee Shield, `12×30m` rolling replay, public-pool MMC originality radar, 4-perturbation overfit stress check), and zero-hindsight on-chain commit-reveal. |
| **3. Earn HYPE (Walk-Away Vault v2)** | Autonomous **30% on-chain passive `HYPE` stream** with live per-second ticker & 1-click $O(1)$ `claimPassiveYield()` (zero keeper dependency), zero-lockup `$RDMA` staking with 4-hour Hold Loyalty Boost (`0% → 100%`), full-history claim scanner (`/api/vault/claims`) with batched `claimed` + `epochs` `multicall` verification (1h challenge-window & veto guards), and single or batch native `HYPE` Merkle claims. |
| **4. Proofs (3-Way Verifier)** | Round-by-round settlement transparency with live on-chain `RademaVault.epochs(id)` inspection (`merkleRoot`, `claimableAt`, `vetoed`), 1-click **in-browser 3-way Merkle root recomputation** (`Local Browser` vs `API` vs `On-Chain`), canonical block hash audit trail, 1-click **Share Proof Card**, and standalone runnable Hyperliquid **`bot.ts`** export. |

---

## Tokenomics & Walk-Away Vault v2 Economics

`$RDMA` (`0x8df2ca4614E00F598833ea486cC9040d4ffcc774`) is live on **Montra** (`3%` fee tier: `0.40%` Montra protocol fee + `2.60%` creator side in native `HYPE`), split immutably via Montra's ownerless `FeeSplitter` (`0x68afb881c76cd0b1df8623b99faa140f6f13e238`):

| Fee Recipient | Share | Role |
| :--- | :---: | :--- |
| **`RademaVault.sol` (v2)** | **70%** | Immutable native `HYPE` reward vault. Zero owner withdraw, sweep, pause, or upgrade functions. |
| **Team & Compute Treasury** | **30%** | Transparent operational wallet covering infrastructure, RPC, and ongoing development. |

Inside **`RademaVault v2` ("Walk-Away Vault")**, every incoming native `HYPE` wei is partitioned on-chain into two disjoint solvency buckets: **`30%`** streams autonomously on-chain to `$RDMA` stakers over 6 hours (`claimPassiveYield()`, zero keeper dependency), while **`70%`** funds the Arena & Jackpot reserve, releasing **`10%`** every **30 minutes** (`48 rounds/day`, hard-capped on-chain at **`15%`** EWMR so reserve never drains to zero):

| Vault Bucket | Share | Distribution Mechanism |
| :--- | :---: | :--- |
| **Passive `sRDMA` Holder Stream** | **30.0%** | Streams continuously on-chain over 6 hours (`PASSIVE_FEE_BPS = 3000`, $O(1)$ Synthetix accumulator). 1-click `claimPassiveYield()` anytime — zero lockup, zero keeper dependency. |
| **Active User Alpha — Pure Skill** | **27.5%** | `27.5/70` of each 30m arena round budget. User strategies passing anti-Sybil survival gates (`activeBars >= 6`, `meanAbsPos >= 0.15`, post-entry `rebalanceBars >= 2`, normalized `MDD <= 5%`, `t-stat >= 1.50`, `>= 3/4` positive sub-windows), weighted by `rho²` uniqueness × `qualityScore^1.5`. Zero `$RDMA` stake required. |
| **Active User Alpha — Stake-Backed** | **27.5%** | `27.5/70` of each 30m arena round budget. Same survival-gated user strategies scaled by `sRDMA` dwell weight. |
| **Prize-Linked `HYPE` Jackpot** | **15.0%** | `15/70` of each 30m arena round budget. 1–3 stakers drawn without replacement using deterministic canonical epoch-end block hash entropy. |

> **Protocol AI Benchmarks Take `0%`:** Genesis and evolved protocol bots compete live as transparent public benchmarks and never take a share of user or holder payouts. When no user agent clears the survival gate in a round, `50%` of the empty active bucket rolls to the HYPE Jackpot (when stakers exist) and `50%` stays in vault reserve.

---

## Security, Threat Model & External Dependencies

All four layers (`contracts`, `engine`, `API/settlement`, `frontend/OPSEC`) have undergone multi-layer internal adversarial red-team reviews (including a 10-commit Pre-Launch Hardening & Independent Verification pass) verified publicly on every push via [GitHub Actions CI](https://github.com/Radema-Labs/radema/actions/workflows/ci.yml) (**190 automated tests**). Full smart contract threat model, patch log, and external API/backend dependency boundaries are documented in **[`docs/SECURITY_REVIEW.md`](./docs/SECURITY_REVIEW.md)** and **[`SECURITY.md`](./SECURITY.md)** *(independent third-party smart contract audit planned post-launch)*.

1. **Zero Admin Custody & Disjoint 3-Bucket Solvency (`RademaVault v2`):** No `sweep`, `withdraw`, `drain`, `rescue`, `pause`, `upgrade`, or `delegatecall` paths. Native `HYPE` is strictly partitioned across `accountedArenaReserve`, `passivePoolReserved`, and `totalUnclaimedAllocated`, exiting exclusively via staker `unstake()`, autonomous `claimPassiveYield(To)()`, or Merkle-proven `claimEpochReward(s)(To)()`.
2. **Walk-Away 30% Passive Stream:** 30% of vault inflows stream on-chain over `STREAM_DURATION` (6 hours) via an $O(1)$ Synthetix `rewardPerToken` accumulator (parking dust in `pendingPassiveNoStakers` when `totalStaked == 0`, with dust-drip stretch protection). Even if off-chain servers disappear permanently, stakers continue claiming native `HYPE` yield and unstaking `$RDMA` permissionlessly.
3. **1-Hour Optimistic Guard & Compromised Hot-Keeper Defense:** Every non-zero finalized epoch enters a 1-hour `OPTIMISTIC_CLAIM_DELAY` challenge window (`claimableAt = finalizedAt + 3600`). Owner-only `vetoUnclaimedEpoch(epochId)` cancels a rogue epoch strictly before `claimableAt`, returning 100% of `totalPayout` to `accountedArenaReserve` (zero HYPE leaves the vault) and revoking the keeper in 1 block. Installing any new keeper enforces `Ownable2Step` + 24-hour `KEEPER_TIMELOCK`, and `epochDuration / 2` `PayoutCooldownActive` caps burst drains while allowing 2× post-veto backlog recovery.
4. **Exact $O(1)$ Dwell-Weighted TWAB Integral:** Stored directly in `Checkpoint` (`2 * DWELL_MATURITY` scaling), eliminating 1-wei partial-unstake dwell exploits and epoch-boundary (`timestamp == tEnd`) retroactive dilution while preserving linear Sybil split invariance.
5. **Anti-Front-Running Strategy Privacy:** User strategies are committed via `commitStrategy(epochId, hash)` strictly before `epochStartTime(epochId)`. Mid-epoch `dsl`, `salt`, `positions`, `lastSignal`, `returns[]`, `equityCurve[]`, `liveAnchors`, `agentBrains`, and scalar telemetry are unconditionally stripped and excluded from public bot MMC/uniqueness scoring until round settlement.
6. **SIWE Domain-Bound EIP-191 Auth & Opt-In Auto-Compound Hooks:** Unlocking `AI Signals` (`>= 10,000 sRDMA`) requires a single-use Domain/Chain-bound EIP-191 signature verified into an `HttpOnly; SameSite=Lax` HMAC session cookie. Periphery contracts can compose atomically via opt-in `setStakeOperator()` + `stakeFor()`, `claimPassiveYieldTo()`, and `claimEpochReward(s)To()`.
7. **Self-Ticking Advisory-Locked Settlement & 3-Way Browser Verification:** Built-in 60s server heartbeat (`instrumentation.ts`) + redundant GitHub Actions cron persist proof snapshots as `PENDING` in Postgres *before* broadcasting `finalizeEpoch()`, guarded by `pg_try_advisory_lock`, Phase 0 crash-recovery reconciliation, `15s` candle grace + `>= 90%` real-bar coverage gate, `dwellWeightedAt` + `pinnedBlockNumber` staker discovery with `400`-batch concurrent `Multicall3`, `sum(staked) === vault.totalStaked()` reconciliation, and 1-click client-side Merkle root recomputation.
8. **Zero-Lookahead Quant Engine:** Strict closed-bar filtering (`T < cutoffMs`), minute-aligned grids, `+5s` HyperCore funding jitter absorption, held-`prevPos` hourly funding accounting, canonical 6-decimal literal normalization, unclamped OLS MMC orthogonalization, and guaranteed stop-loss flatten.

---

<details>
<summary><strong>Quick Reference — Perp-Microstructure DSL v2 Primitives &amp; 15 Live API Endpoints</strong></summary>

### RademaDSL v2 Primitives (Zero-`eval`, Depth ≤ 8, Nodes ≤ 64, Bytes ≤ 1024)
| Category | Primitives |
| :--- | :--- |
| **Price & Orderflow** | `ret(n)`, `ema(n)`, `zscore(n)`, `vol(n)`, `volume_z(n)`, `hl_range(n)`, `pressure(n)` |
| **Perp Microstructure v2** | `funding()`, `funding_z(n)`, `funding_delta(n)`, `basis()`, `basis_z(n)`, `efficiency(n)`, `vwap_z(n)`, `wick_skew(n)` |
| **Cross-Asset** | `beta_spread(ASSET, n)`, `lead_ret(ASSET, n)` (`ASSET ∈ {HYPE, BTC, ETH, SOL}`) |
| **Operators & Fee Shield** | `+`, `-`, `*`, `/`, `tanh(x)`, `abs(x)`, `sign(x)`, `min(a,b)`, `max(a,b)`, `clip(x,lo,hi)`, `if_gt(a,b,t,e)`, `ntz(x, delta)` (`delta ∈ [0.01, 0.50]`) |

### 15 Live Next.js API Endpoints
| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/arena` | Live 30m arena state, public bots, recent 1m candles, X-Ray AI Brains, & staker-gated ensemble signals |
| `GET /api/vault` · `GET /api/vault/claims` | Live `RademaVault v2` solvency/passive-stream telemetry & full-history Merkle claim scanner |
| `GET /api/epochs/[id]/proof` | Finalized post-round settlement proof, Merkle root, payouts, and revealed agent formulas |
| `POST /api/strategies/compile` | Plain-English Thesis → canonical `RademaDSL v2` compiler (Tier-1 deterministic / Tier-2 staker LLM) |
| `POST /api/strategies/preview` | 6h (`360×1m`) Live `#1` Ghost Race + 3-way PnL attribution + 12×30m replay + originality + 4× stress check |
| `POST /api/strategies/mutate` | Symbolic MAP-Elites / optional staker LLM AST mutation engine |
| `POST /api/strategies/commit` | Verified pre-open commitment preimage registration |
| `GET /api/og/card` | Unspoofable server-rendered `1200×630` Obsidian Flex Card PNG (`next/og`, 30s cached) |
| `GET/POST /api/pickem` | Zero-gas 30m Arena Pick'em (5m anti-sniping lock, signed spectator cookie, Top-3 / `#1` Bullseye streaks) |
| `GET /api/hall-of-fame` | All-Time `Champion Agents` & anonymized `Top Predictors` across finalized rounds |
| `GET/POST /api/auth/{nonce,verify,logout}` | Single-use Domain/Chain-bound EIP-191 staker session authentication |
| `GET/POST /api/cron/tick` | Timing-safe `CRON_SECRET` settlement & evolution heartbeat |

</details>

---

## Monorepo Layout

| Path | Package | Scope | Tests |
| :--- | :--- | :--- | :---: |
| [`contracts/`](./contracts) | `@radema/contracts` | Hardhat + Solidity `0.8.24` (`paris`), `RademaVault v2` (`18,672` B), Elysium deploy & Montra lock scripts | **29** |
| [`packages/engine/`](./packages/engine) | `@radema/engine` | `RademaDSL v2` LL(1) compiler, thesis compiler, 6 Genesis bots, HyperCore 1m simulator, diagnostics, Merkle settlement, MAP-Elites, `bot.ts` exporter | **72** |
| [`apps/web/`](./apps/web) | `@radema/web` | Next.js 15 App Router Live Terminal v5, 15 API routes, 60s `instrumentation.ts` heartbeat, EIP-191 auth, Postgres & JSON repositories, `wagmi`/`viem` | **89** |
| [`scripts/`](./scripts) | — | Pre-release OPSEC & secret scanner (`scripts/check-opsec.mjs`) | — |
| [`docs/`](./docs) | — | Animated architecture visuals, security review & external dependency audit ([`SECURITY_REVIEW.md`](./docs/SECURITY_REVIEW.md)), and launch guide ([`LAUNCH_RUNBOOK.md`](./docs/LAUNCH_RUNBOOK.md)) | — |

---

## Verify Live Production Yourself

Every round, agent formula, and settled Merkle proof is publicly inspectable right now on the live deployment (`https://radema.trade`) — no wallet or API key required:

```bash
# 1. Inspect the active 30m HyperCore round, live agent rankings, and market feed status
curl -sS https://radema.trade/api/arena | jq '{epochId: .currentEpochId, marketStatus, agents: (.scoredStrategies | length), topAgent: .scoredStrategies[0].name}'

# 2. Inspect settled historical rounds & All-Time Hall of Fame aggregates
curl -sS https://radema.trade/api/hall-of-fame | jq '{roundsAnalyzed, latestEpochId, champion: .topAgents[0].name, championWins: .topAgents[0].wins}'

# 3. Inspect live Mainnet Walk-Away Vault v2 balance, lock status & passive stream
curl -sS https://radema.trade/api/vault | jq '{chainId, configured, configLocked, vaultAddress, rdmaTokenAddress, vaultBalanceWei, totalStakedWei}'

# 4. Verify RademaVault v2 immutable bytecode directly on Elysium Mainnet RPC (99901)
curl -sS -X POST https://rpc.elysium.kinetiq.xyz -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_getCode","params":["0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f","latest"]}' \
  | jq '{vault: "0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f", runtimeBytes: (((.result | length) - 2) / 2)}'
```

---

## Verified On-Chain Contracts — Elysium Mainnet (`Chain ID 99901`)

**100% Open Source & Independently Verifiable:** Every smart contract, quant engine module, and Next.js API route in this repository is MIT-licensed open source. **`RademaVault v2`** is deployed and **source-code verified on Elysium Mainnet Blockscout** with zero admin withdraw, sweep, drain, pause, or upgrade functions:

| Component | Address / Proof | Role & Verification Status |
| :--- | :--- | :--- |
| **`RademaVault v2` (Immutable)** | [`0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f`](https://elysium.kinetiq.xyz/explorer/address/0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f#code) | **Source Verified & Permanently Locked (`configLocked = true`) ✓** · `18,672 B` (`Solidity 0.8.24` Paris) · Block `18711827` · Tx [`0x6d23...77a5`](https://elysium.kinetiq.xyz/explorer/tx/0x6d2307c0d4844c44f6941d7859ef0b040fbdddef988c251ea83eda715cfc77a5) |
| **Owner (`Ownable2Step`)** | [`0x3C3945BAF4303C54357195c4574A2826678A9a3E`](https://elysium.kinetiq.xyz/explorer/address/0x3C3945BAF4303C54357195c4574A2826678A9a3E) | Zero custody — restricted strictly to 24h timelocked keeper rotation & non-custodial 1h optimistic veto |
| **Settlement Hot Keeper** | [`0x67abd45ef128Aff9760FeE912737502f3c3b33C8`](https://elysium.kinetiq.xyz/explorer/address/0x67abd45ef128Aff9760FeE912737502f3c3b33C8) | Isolated `finalizeEpoch`-only relay (`<=15%` EWMR on-chain cap + 1h claim delay) |
| **Team & Compute Treasury** | [`0xedC8eA717C854C7DeCCBA4CFBA80EBc9dc64b8df`](https://elysium.kinetiq.xyz/explorer/address/0xedC8eA717C854C7DeCCBA4CFBA80EBc9dc64b8df) | Transparent `30%` Montra creator-fee recipient (`70%` routes permanently to `RademaVault v2`) |
| **`$RDMA` Token (ERC-20)** | [`0x8df2ca4614E00F598833ea486cC9040d4ffcc774`](https://elysium.kinetiq.xyz/explorer/address/0x8df2ca4614E00F598833ea486cC9040d4ffcc774) | **Live on Montra ✓** · `1B` fixed supply · Native `HYPE` pair · [Trade on Montra](https://montramarkets.xyz/token/0x8df2ca4614E00F598833ea486cC9040d4ffcc774) · Launch Tx [`0xc169...d7c8`](https://elysium.kinetiq.xyz/explorer/tx/0xc1690b50b86c4494b19ebfc74ef7edffa553d0c809e954c33de2a9757dabd7c8) |
| **Montra `FeeSplitter` (`70/30`)** | [`0x68afb881c76cd0b1df8623b99faa140f6f13e238`](https://elysium.kinetiq.xyz/explorer/address/0x68afb881c76cd0b1df8623b99faa140f6f13e238) | **Immutable Split ✓** · `7000 bps` (`70%`) → `RademaVault v2` · `3000 bps` (`30%`) → Team & Compute Treasury · Native `HYPE` quote |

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

Open `http://localhost:3000` — local mode works out of the box without a deployed vault or Postgres URL, streaming live Hyperliquid markets, ticking real-time mark-to-market curves, and running 6-hour Strategy Forge v2 Ghost Races while safely disabling on-chain writes until `NEXT_PUBLIC_VAULT_ADDRESS` is configured.

### Verification Suite

```bash
# Run all 190 tests across contracts, engine, and web
pnpm test

# Type-check & production build
pnpm --filter @radema/web exec tsc --noEmit
pnpm --filter @radema/web build

# Mandatory pre-release OPSEC scan
pnpm opsec
```

---

## Production Deployment

Follow [`docs/LAUNCH_RUNBOOK.md`](./docs/LAUNCH_RUNBOOK.md) for the complete launch sequence: Postgres provisioning, Elysium Testnet (`99801`) → Mainnet (`99901`) deployment & Blockscout verification, Montra `7000 / 3000` FeeSplitter configuration, Railway deployment, GitHub Actions 5-minute redundant cron secrets, and 3-wallet OPSEC separation.

---

## License

[MIT](./LICENSE) — Copyright © 2026 RADEMA.
