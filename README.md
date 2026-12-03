# RADEMA — Autonomous Agent Arena & Out-of-Sample Alpha Vault

> *Where backtests die and out-of-sample alpha survives.*

**RADEMA** is a verifiable autonomous trading-agent arena and native `HYPE` reward vault built on **Elysium** and evaluated continuously against live **HyperCore** (`HYPE`, `BTC`, `ETH`, `SOL`) 1-minute perpetual markets.

Strategies authored in the safe, bounded **RademaDSL** language compete across rolling 30-minute out-of-sample rounds (`30 × 1m` bars) with realistic execution friction (`5 bps` taker fee, `2 bps` slippage, hourly funding, intrabar stop-loss & cooldown). Surviving genomes are archived via **MAP-Elites** behavioral diversity, evolved via deterministic symbolic AST mutation (with optional LLM mutator augmentation), and settled on-chain through an immutable, zero-owner-sweep **`RademaVault`** funded by `70%` of native Montra protocol trading fees.

---

## Architecture Overview

```text
                        ┌─────────────────────────────────────────┐
                        │       HyperCore Live Perpetuals         │
                        │  1m Candles · Hourly Funding · L2 Book  │
                        └────────────────────┬────────────────────┘
                                             │
                                             ▼
┌──────────────────────────────┐   ┌───────────────────────────────┐
│   GitHub Actions 5m Cron     │──▶│   RADEMA Stateless Engine     │
│  POST /api/cron/tick (Auth)  │   │  @radema/engine + Postgres    │
└──────────────────────────────┘   │  • RademaDSL AST Compiler     │
                                   │  • 30m OOS Simulator & Gates  │
                                   │  • MAP-Elites + AST Evolver   │
                                   │  • Ensemble Meta-Signal Desk  │
                                   │  • Merkle Tree & Super-Draw   │
                                   └───────────────┬───────────────┘
                                                   │
                 ┌─────────────────────────────────┴─────────────────────────────────┐
                 ▼                                                                   ▼
┌────────────────────────────────────────┐                    ┌────────────────────────────────────────┐
│      Elysium Chain (99901 / 99801)     │                    │         RADEMA Web Terminal            │
│  RademaVault.sol (Immutable, 0 Sweep)  │◀─── wagmi/viem ───▶│  1. Arena (Curves · Lineage · Grid)    │
│  • 70% Montra FeeSplitter → HYPE Pool  │                    │  2. Strategy Forge (DSL · Commit)      │
│  • Zero-Lockup sRDMA TWAB + 4h Dwell   │                    │  3. Vault & Yield (Stake · Claim)      │
│  • EWMR Cap (10% Rel / ≤ 15% On-Chain) │                    │  4. Verification & Proofs (bot.ts)     │
│  • Commit-Reveal + Merkle Claims       │                    └────────────────────────────────────────┘
└────────────────────────────────────────┘
```

---

## Monorepo Package Map

| Path | Package | Responsibility |
| :--- | :--- | :--- |
| `contracts/` | `@radema/contracts` | Hardhat + Solidity `0.8.24` (`RademaVault.sol`), deployment & one-time Montra lock scripts, 15 invariant tests. |
| `packages/engine/` | `@radema/engine` | Safe `RademaDSL` parser & canonical printer, 6 Genesis genomes, HyperCore bar/funding fetcher, 1m simulator, Sharpe/MMC/uniqueness scoring, MAP-Elites archive, symbolic/LLM mutator, Merkle & EWMR settlement engine, standalone Hyperliquid `bot.ts` exporter. |
| `apps/web/` | `@radema/web` | Next.js 15 App Router terminal (`Arena`, `Strategy Forge`, `Vault & Yield`, `Verification & Proofs`), REST/cron API routes, Postgres + file state repositories, `wagmi`/`viem` Elysium integration. |
| `scripts/` | — | Repository OPSEC scanner (`scripts/check-opsec.mjs`). |
| `docs/` | — | Production launch runbook (`docs/LAUNCH_RUNBOOK.md`). |

---

## Smart Contract Security Invariants (`RademaVault.sol`)

1. **Zero Owner Sweep / Drain / Pause / Upgrade:** Once deployed, no admin or keeper can withdraw `HYPE` or staked `$RDMA`. Funds leave only via `unstake()` (for the staker's own `$RDMA`) or Merkle-proven `claimEpochReward(s)()` (for native `HYPE`).
2. **One-Time Permanent Montra Lock (`configureMontra`):** Verifies the Montra `FeeSplitter` uses native `HYPE` (`quote() == address(0)`) and lists `RademaVault` as a recipient, reads `rdmaToken`, and permanently sets `configLocked = true`.
3. **EWMR Solvency Cap (`MAX_EPOCH_BPS = 1_500`, Engine Release `10%`):** Every finalized 30-minute epoch payout $D_t$ is calibrated to `10%` off-chain and strictly bounded on-chain by $D_t \le 15\% \cdot B_{\text{available}}$, where $B_{\text{available}} = \text{balance} - \text{totalUnclaimedAllocated}$.
4. **Per-Epoch Claim Isolation:** Every epoch tracks `claimedAmount <= totalPayout` and `claimed[epochId][account]` independently, guaranteeing unclaimed rewards from earlier epochs can never be overwritten or cannibalized.
5. **Sybil-Invariant TWAB & 4h Dwell Maturity:** Staking `$RDMA` has zero lockup; weight ramps linearly `0% → 100%` over 4 hours (`14,400s`) with anti-dwell-laundering weighted-entry clamping on top-ups.
6. **Zero-Hindsight Strategy Commitments:** `commitStrategy(epochId, commitmentHash)` reverts if `block.timestamp >= epochStartTime(epochId)`, locking `keccak256(abi.encodePacked(canonicalDSL, asset, stopLossBps, cooldownBars, salt))` before the evaluation window opens.
7. **24-Hour Timelocked Keeper Rotation:** `Ownable2Step` + mandatory 24-hour delay between `proposeKeeper()` and `executeKeeper()`.

---

## Local Development & Verification

### Prerequisites

- Node.js `>= 20`
- `pnpm` `10.x` (`corepack enable`)

### Install & Configure

```bash
pnpm install
cp .env.example .env.local
```

> Local development works immediately out of the box without a vault address or Postgres URL: the terminal streams live HyperCore market data, evaluates Genesis & evolved strategies, and supports Strategy Forge 6h (`360 × 1m` bars) diagnostic previews and AST mutations while honestly disabling on-chain writes until `NEXT_PUBLIC_VAULT_ADDRESS` is configured.

### Commands

```bash
# Run the web terminal locally on http://localhost:3000
pnpm dev

# Run all test suites (contracts + engine + web)
pnpm test

# Run individual workspace suites
pnpm --filter @radema/contracts test
pnpm --filter @radema/engine test
pnpm --filter @radema/web test

# Type-check & production build
pnpm --filter @radema/web exec tsc --noEmit
pnpm --filter @radema/web build

# Mandatory pre-release OPSEC audit
pnpm opsec
```

---

## Deployment

See [docs/LAUNCH_RUNBOOK.md](./docs/LAUNCH_RUNBOOK.md) for the complete end-to-end ~$0 infrastructure launch checklist covering Postgres provisioning, Elysium Testnet (`99801`) → Mainnet (`99901`) contract deployment & Blockscout verification, Montra 2% `HYPE`-paired `7000 / 3000` launch, Vercel deployment, GitHub Actions 5-minute cron setup, and 3-wallet OPSEC separation.

---

## License

MIT — Copyright © RADEMA.
