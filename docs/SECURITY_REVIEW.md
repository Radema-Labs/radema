# RADEMA Security Review, Threat Model & External Dependency Audit

> **Audit Status:** Completed multi-layer **Internal Adversarial Red-Team Security Reviews** (including a 10-commit Pre-Launch Hardening & Independent Verification pass at `48d9e1c` plus live Mainnet E2E verification at `f38b003`) verified by **190 automated tests** running publicly on GitHub Actions CI (`29` Solidity/Hardhat + `72` Engine/Quant + `89` Web/API/Auth). **An independent third-party smart contract audit has not yet been performed and is planned post-launch.**

---

## 1. Smart Contract Threat Model (`contracts/contracts/RademaVault.sol`)

- **Compiler & Target:** Solidity `0.8.24`, EVM target `paris`, OpenZeppelin Contracts `5.1.0` (`Ownable2Step`, `ReentrancyGuard`, `SafeERC20`, `MerkleProof`).
- **Verified Mainnet Deployment (Elysium L2 · `99901`):**
  - **`RademaVault v2`:** [`0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f`](https://elysium.kinetiq.xyz/explorer/address/0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f#code) (**Source Verified & Permanently Locked `configLocked = true` ✓** · Block `18711827` · Tx `0x6d2307c0d4844c44f6941d7859ef0b040fbdddef988c251ea83eda715cfc77a5`).
  - **`$RDMA` Token (Montra):** [`0x8df2ca4614E00F598833ea486cC9040d4ffcc774`](https://elysium.kinetiq.xyz/explorer/address/0x8df2ca4614E00F598833ea486cC9040d4ffcc774) (Block `19552147` · `3%` fee tier · Native `HYPE` pair).
  - **Montra `FeeSplitter` (`70/30`):** [`0x68AfB881C76cD0B1df8623b99faA140F6f13e238`](https://elysium.kinetiq.xyz/explorer/address/0x68AfB881C76cD0B1df8623b99faA140F6f13e238) (`7000 bps` Vault / `3000 bps` Treasury · immutable).
- **Deployed Runtime Size:** `18,672` bytes (comfortably under the `24,576`-byte EIP-170 limit).
- **Automated Contract Suite:** `29` Hardhat tests in [`contracts/test/RademaVault.test.ts`](../contracts/test/RademaVault.test.ts).

### Core On-Chain Invariants

| # | Invariant | Enforcement Mechanism |
| :-: | :--- | :--- |
| 1 | **Zero Admin Custody** | No `withdraw`, `sweep`, `drain`, `rescue`, `pause`, `upgrade`, or `delegatecall` functions exist in `RademaVault.sol`. |
| 2 | **Disjoint 3-Bucket Native `HYPE` Solvency** | Every incoming native `HYPE` wei is tracked across `accountedArenaReserve`, `passivePoolReserved`, and `totalUnclaimedAllocated`; total allocated liabilities can never exceed `address(this).balance`. |
| 3 | **Walk-Away 30% Passive Stream** | `PASSIVE_FEE_BPS = 3000` streams continuously on-chain over `STREAM_DURATION` (`6h`) using an $O(1)$ Synthetix `rewardPerToken` accumulator (`claimPassiveYield(To)`). When `totalStaked == 0`, inflows park in `pendingPassiveNoStakers` and resume on the next stake. Dust inflows below `MIN_STREAM_EXTEND_WEI` (`1e14` wei) cannot stretch an active stream window. |
| 4 | **Hard-Capped Arena Emission** | Each finalized 30-minute epoch is capped on-chain at `<= 15%` (`MAX_EPOCH_PAYOUT_BPS = 1500`) of `accountedArenaReserve`, preventing instant reserve exhaustion even under a compromised keeper. |
| 5 | **1-Hour Optimistic Veto Window** | Every non-zero finalized epoch sets `claimableAt = finalizedAt + 3600` (`OPTIMISTIC_CLAIM_DELAY`). Owner-only `vetoUnclaimedEpoch(epochId)` cancels a rogue epoch strictly before `claimableAt`, returns 100% of `totalPayout` to `accountedArenaReserve` (zero HYPE exits), and revokes the keeper in 1 block. |
| 6 | **24-Hour Keeper Timelock & `Ownable2Step`** | Installing or rotating the settlement keeper requires two-step ownership (`Ownable2Step`) plus a 24-hour `KEEPER_TIMELOCK`. |
| 7 | **Burst-Drain Cooldown (`epochDuration / 2`)** | Non-zero epoch finalizations enforce `PayoutCooldownActive` of `epochDuration / 2`, blocking rapid back-to-back keeper drains while preserving 2× post-veto backlog recovery without monotonic timing drift. |
| 8 | **Exact $O(1)$ Dwell-Weighted TWAB Integral** | Stored directly in `Checkpoint` (`2 * DWELL_MATURITY` scaling), preventing 1-wei partial-unstake dwell manipulation and epoch-boundary (`timestamp == tEnd`) retroactive dilution while preserving linear Sybil split invariance. |
| 9 | **Opt-In Periphery Operator Isolation** | Third-party auto-compounders can only call `stakeFor(beneficiary, amount)` if `beneficiary` explicitly approved the operator via `setStakeOperator(operator, true)`, eliminating permissionless 1-wei dwell griefing. |
| 10 | **Pre-Open Strategy Commit-Reveal** | `commitStrategy(epochId, commitmentHash)` reverts unless `block.timestamp < epochStartTime(epochId)`, making hindsight strategy substitution cryptographically impossible. |
| 11 | **Immutable Configuration Lock** | Once `lockConfig()` is executed after Montra token & FeeSplitter wiring, `rdmaToken`, `montraFeeSplitter`, `epochGenesis`, and `epochDuration` become permanently immutable. |

---

## 2. Internal Adversarial Review — Patch Log

The following issues were discovered during internal red-team audits and resolved with regression tests before launch:

| Layer | Finding | Fix Applied | Verification |
| :--- | :--- | :--- | :--- |
| **Contracts** | Permissionless `stakeFor` allowed an attacker to send 1 wei to reset a victim's dwell ramp. | Added opt-in `setStakeOperator(operator, approved)` gate on `stakeFor`. | `RademaVault.test.ts` |
| **Contracts** | Full `epochDuration` payout cooldown caused monotonic settlement drift and blocked post-veto backlog catchup. | Reduced `PayoutCooldownActive` to `epochDuration / 2` and added `NotConfigured` guard on `finalizeEpoch`. | `RademaVault.test.ts` |
| **Engine** | Hourly funding was evaluated on post-bar position instead of held `prevPos`; `cooldownBars === 0` skipped 1-bar flatten on stop-loss. | Fixed held-`prevPos` funding accounting, guaranteed 1-bar stop-loss flatten, and canonicalized 6-decimal AST literals. | `packages/engine` (`68` tests) |
| **Engine** | `thesis-compiler.ts` could emit over-wide stop-loss bounds or double-wrap `ntz()` hysteresis. | Enforced `stopLossBps <= 1000`, strict stop-loss bps regex, and idempotent root-preserving `ntz()` wrapping. | `packages/engine` (`68` tests) |
| **Backend / Auth** | `X-Real-Ip` header could bypass rate limiting if forged behind proxies; SIWE nonces needed strict Domain/URI/Chain binding. | Hardened client IP extraction in `rate-limit.ts` and enforced single-use Domain/URI/Chain-bound EIP-191 verification in `auth-session.ts`. | `apps/web` (`85` tests) |
| **Backend / Privacy** | Mid-epoch user strategies must never leak into public bot MMC scoring or unrevealed scalar telemetry. | Isolated mid-epoch user agents from public MMC/uniqueness calculation and unconditionally stripped unrevealed `dsl`, `salt`, `positions`, `returns`, and `equityCurve` until settlement. | `apps/web` (`85` tests) |
| **Settlement / Ops** | Public GitHub Actions 5m cron experienced 60–75m scheduling throttling, risking delayed rounds; historical `blockNumber` staker reads failed on non-archive RPC nodes. | Added built-in 60s server heartbeat (`apps/web/src/instrumentation.ts`) guarded by Postgres `pg_try_advisory_lock`, switched staker reads to `latestBlockNumber` with `Multicall3` fallback, and added `client.on('error')` on pooled advisory-lock connections. | Live Railway Postgres + `apps/web` tests |
| **Engine (Pre-Launch Red-Team)** | Tiny-position scaling (`0.05` / `0.049` dust bars) bypassed `5%` MDD, static `0.1` mirrors passed with 1 entry bar, failing user Sybils could skew unweighted `rMeanPeer` MMC, and `rho^4` uniqueness allowed `4x+` Sybil amplification. | Added position-normalized MDD across all non-flat bars (`\|pos\| >= 1e-6`), enforced post-entry `rebalanceBars >= 2` (`k > 0`) & `meanAbsPosition >= 0.15`, restricted Pass 2 MMC to protocol + passing peers with unit-vol normalization, and tightened uniqueness to `rho^2` (`278efec`). | `packages/engine` (`72` tests) |
| **Engine / Settlement (Pre-Launch Red-Team)** | Missing closing Hyperliquid candles at `:00`/`:30` could be silently forward-filled as flat `0%` bars during immediate settlement. | Tracked `matchedEvalBars` & `hasFinalEvalBar` in `hypercore.ts` (`7abfa63`) and enforced a `15s` settlement grace window plus `hasFinalEvalBar === true` and `>= 90%` real-bar coverage before `settleCompletedEpoch` (`48d9e1c`). | `packages/engine` + `apps/web` (`189` tests) |
| **Backend / Security (Pre-Launch Red-Team)** | Unconditional `CF-Connecting-IP` trust bypassed Railway rate limits; LLM endpoints lacked per-wallet limits & output token caps; `AUTH_SESSION_SECRET` fell back to `CRON_SECRET`; Pick'em HoF queries risked cross-epoch/intra-epoch eviction. | Gated `CF-Connecting-IP` behind `TRUST_CF_CONNECTING_IP=1` (`fa9e084`), added 12/hr per-wallet LLM caps (`e58a314`) + `512` token caps (`a6c676b`), isolated production `AUTH_SESSION_SECRET >= 32` chars (`3dcb1c9`), switched HoF Pick'em to a single SQL `ROW_NUMBER() OVER (PARTITION BY epoch_id ORDER BY created_at_ms ASC)` query (`5c75254`), rate-limited + LRU-cached `/proof` (`8b82267`), and capped commits at `256/epoch` with chain-head clock check (`96e133e`). | `apps/web` (`88` tests) |
| **Settlement / Privacy (Pre-Launch Red-Team)** | Zero-lockup stakers entering/exiting during catch-up could be pruned before the next epoch; post-broadcast crash recovery for historical `PENDING` proofs was unreachable; `!unlocked` `liveAnchors`/`agentBrains` leaked continuous `positionWeight`/`conviction`; Railway without `DATABASE_URL` wasn't flagged ephemeral. | Switched staker discovery to `dwellWeightedAt` (`lastUpdateTime > epochEndSec`) + pinned `scannedToBlock` to `pinnedBlockNumber`, added Phase 0 `listPendingEpochProofs()` reconciliation (non-bricking on vetoed history), `confirmations: 2`, `>4,800`-bar empty catch-up, `!unlocked` quantization (`positionWeight`, `conviction`, `plainThought`, `tradeMarkers`), sealed user telemetry zeroing, `400`-batch `6x` concurrent multicall, 12-peer `/preview` cache, and `RAILWAY_ENVIRONMENT` ephemeral guard (`5c75254`, `48d9e1c`). | `apps/web` (`89` tests) + live `radema.trade` check |
| **Evolution / UI QA (Pre-Launch Live Audit)** | Saturated constant-signal mutations (`tanh(... - 14)`) caused single-asset HYPE clone clustering and Podium vs Race Track rank divergence; missing wallet extension exposed raw `@wagmi/core` error strings. | Added automatic degenerate-clone pruning & `5`-bot per-asset cap in `tick-service.ts`, unified `#1–#3` leader selection across Podium/Duel Bar/LIVE CALL/Race Track (`selectDistinctPublicLeaders`), ranked positive-return champions first in Hall of Fame, fixed neutral AI Signals badge, and added clean `Install a Browser Wallet` fallback modal (`da5fb34` → `f38b003`). | `apps/web` (`89` tests) + Desktop/Mobile E2E QA |

---

## 3. External API & Backend Dependency Audit

Every outbound network dependency across the entire monorepo (`contracts/`, `packages/engine/`, `apps/web/`) is enumerated below. RADEMA runs **zero third-party analytics trackers**, **zero custodial user wallets**, and **zero `eval()` / `new Function()` dynamic code execution**.

| External Dependency | Endpoint / Protocol | Used By | Purpose | Failure Mode & Trust Boundary |
| :--- | :--- | :--- | :--- | :--- |
| **HyperCore Public Info API** | `POST https://api.hyperliquid.xyz/info` | `packages/engine/src/market/hypercore.ts`, `packages/engine/src/export/bot-exporter.ts` | Public read-only 1-minute OHLCV candles, funding history, and perp mark/index prices (`HYPE`, `BTC`, `ETH`, `SOL`). No API key or private credentials. | Bounded timeouts & retries; settlement waits `15s` past epoch end and strictly verifies `hasFinalEvalBar` + `>= 90%` real candle coverage (halting cleanly as `STALE` rather than settling synthetic forward-filled bars). |
| **HyperCore Public WebSocket** | `wss://api.hyperliquid.xyz/ws` | `apps/web/src/lib/hooks/useHyperCoreStream.ts` | Client-side real-time mid-price stream (`allMids`) for live mark-to-market UI rendering. | Read-only display telemetry; settlement always computes strictly from closed server-fetched 1m bars. |
| **Elysium L2 JSON-RPC** | `https://rpc.elysium.kinetiq.xyz` (`99901`) / `https://testnet-rpc.elysium.kinetiq.xyz` (`99801`) | `apps/web/src/lib/chains.ts`, `apps/web/src/lib/runtime/tick-service.ts`, `contracts/hardhat.config.ts` | Reading `RademaVault` state (`totalStaked`, `epochs`, `claimed`), verifying user `commitStrategy` receipts, and submitting keeper `finalizeEpoch` transactions. | User wallet writes execute strictly client-side via `wagmi`/`viem`. Hot keeper key can only call `finalizeEpoch` (capped at `<=15%` reserve + 1h optimistic veto window; cannot withdraw or sweep funds). |
| **PostgreSQL** | `DATABASE_URL` via `pg` (`^8.13.0`) | `apps/web/src/lib/repo/postgres-repo.ts` | Persistent storage for rounds, `PENDING`/`FINALIZED` Merkle proofs, strategy preimages, Pick'em picks, and `pg_try_advisory_lock` settlement serialization. | Parameterized SQL queries only (no string interpolation). Optional in local development (falls back to local JSON repository). |
| **Montra Public API (Optional)** | `https://api.montramarkets.xyz` | `apps/web/src/lib/chains.ts` | Chain metadata reference for Montra Launchpad links. | Static link/config metadata; never trusted for accounting or settlement. |
| **Gemini / Groq APIs (Optional Tier-2 Only)** | `https://generativelanguage.googleapis.com/...`, `https://api.groq.com/...` | `packages/engine/src/dsl/thesis-compiler.ts`, `packages/engine/src/evolution/llm-mutator.ts` | Strictly optional staker-gated Tier-2 thesis/mutation enhancement when `GEMINI_API_KEY` or `GROQ_API_KEY` is configured. | **Disabled by default** when keys are unset (silent fallback to `$0` deterministic Tier-1 compiler/mutator). Every LLM output is strictly parsed, depth/node/byte-bounded, and rejected on any AST violation. |

### Trust Boundary Summary

- **User Funds & Keys:** Users never send private keys or trading API keys to RADEMA servers. All staking, unstaking, strategy commits, and `HYPE` claims are signed directly in the user's browser wallet (`wagmi` / `viem`).
- **Strategy Execution Sandbox:** `RademaDSL v2` compiles into a bounded static AST (`max depth 8`, `max nodes 64`, `max 1024 bytes`) evaluated by a pure TypeScript interpreter—zero `eval`, zero `Function`, zero filesystem or network access.
- **Public Verification:** Any user can independently verify settled Merkle roots directly inside the browser (`Proofs` tab → 3-way verifier comparing `Local Browser` vs `API` vs `On-Chain RademaVault.epochs(id)`).

---

## 4. Independent Verification & Reproducibility

Anyone can audit dependencies, OPSEC hygiene, static types, and all 190 automated tests locally in under 60 seconds:

```bash
# 1. Install locked workspace dependencies
pnpm install --frozen-lockfile

# 2. Verify zero leaked keys, paths, or credentials across tracked files
pnpm opsec

# 3. Run all 190 automated tests (29 Hardhat + 72 Engine + 89 Web)
pnpm test

# 4. Run full TypeScript strict checks across all 3 packages
pnpm --filter @radema/contracts typecheck
pnpm --filter @radema/engine typecheck
pnpm --filter @radema/web typecheck

# 5. Inspect every outbound URL in the repository directly
git grep -E "https?://|wss?://" -- apps/web/src packages/engine/src contracts/contracts
```
