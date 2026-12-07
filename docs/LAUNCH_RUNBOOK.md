# RADEMA Production Launch Runbook

This runbook documents the complete, zero-cost-tier (~$0/mo) production deployment sequence for **RADEMA** on **Elysium Mainnet (`99901`)** using **Montra**, **Neon / Supabase Postgres**, **Vercel Hobby**, and **GitHub Actions**.

---

## 1. Three-Wallet OPSEC Separation (Mandatory)

Never reuse a single private key across contract ownership, automated settlement, and treasury operations. Provision three distinct fresh wallets before touching Testnet or Mainnet:

| Role | Environment Variable | Custody | Permissions & Blast Radius |
| :--- | :--- | :--- | :--- |
| **1. Owner / Deployer** | `DEPLOYER_PRIVATE_KEY` (local CLI only — **never** in Vercel or GitHub) | Hardware wallet / cold multisig recommended | Deploys `RademaVault v2`, runs one-time `configureMontra(splitter)`, can call `revokeKeeper()`, can call non-custodial `vetoUnclaimedEpoch(epochId)` strictly inside the 1h challenge window (returns 100% to reserve + revokes keeper), and can propose 24h-timelocked keeper rotations. Cannot sweep funds. |
| **2. Settlement Keeper** | `KEEPER_PRIVATE_KEY` (Vercel server secret only) | Dedicated low-balance hot wallet (gas-only HYPE) | Calls `finalizeEpoch()` once per 30m round. Cannot withdraw `HYPE`, cannot modify `montraSplitter` or `rdmaToken`, releases `10%` off-chain EWMR, and is hard-capped at `<= 15%` EWMR on-chain per round. |
| **3. Team & Compute Treasury** | `NEXT_PUBLIC_TEAM_TREASURY_ADDRESS` (public address only) | Cold wallet / multisig | Receives the fixed `30%` share (`3000 bps`) from Montra's native `FeeSplitter` for compute, RPC, and LLM operations. Never touches vault funds. |

---

## 2. Provision Free Managed PostgreSQL (Neon or Supabase)

1. Create a free-tier PostgreSQL project on **Neon** or **Supabase**.
2. Copy the pooled TLS connection string (`postgresql://...`) as `DATABASE_URL`.
3. No manual SQL migrations are required: `@radema/web`'s Postgres repository (`apps/web/src/lib/repo/postgres-repo.ts`) auto-creates its schema tables (`radema_state_kv`, `radema_strategies`, `radema_epoch_proofs`) idempotently on first boot.
4. Confirm SSL is enabled (`?sslmode=require`) for Vercel serverless connections.

---

## 3. Deploy & Verify `RademaVault` on Elysium Testnet (`99801`) First

Always execute a complete dry run on **Elysium Testnet (`99801`)** before Mainnet:

```bash
# Export temporary deployment env vars in your local terminal (never commit to git)
export DEPLOYER_PRIVATE_KEY="0x..."
export INITIAL_OWNER="0x..."      # Owner / multisig address
export INITIAL_KEEPER="0x..."     # Dedicated gas-only keeper address
export EPOCH_DURATION="1800"      # 30 minutes (30 x 1m bars)

# 1. Compile and run all 29 invariant tests
pnpm --filter @radema/contracts test

# 2. Deploy RademaVault to Elysium Testnet (99801)
pnpm --filter @radema/contracts deploy:testnet
```

Record the deployed vault address from `contracts/deployments/elysiumTestnet.json`, then verify source code on Elysium Testnet Blockscout using the exact printed command:

```bash
pnpm --filter @radema/contracts exec hardhat verify \
  --network elysiumTestnet \
  <VAULT_ADDRESS> \
  <INITIAL_OWNER> \
  <INITIAL_KEEPER> \
  <GENESIS_TIME> \
  1800
```

Confirm the verified contract on `https://testnet.elysium.kinetiq.xyz/explorer/address/<VAULT_ADDRESS>` shows:
- Zero owner sweep / withdraw / pause functions.
- `PASSIVE_FEE_BPS == 3000`, `STREAM_DURATION == 21600`, `OPTIMISTIC_CLAIM_DELAY == 3600`, `MAX_EPOCH_BPS == 1500`, `DWELL_MATURITY == 14400`, `KEEPER_TIMELOCK == 86400`.

---

## 4. Deploy & Verify `RademaVault` on Elysium Mainnet (`99901`)

Choose a clean future `GENESIS_TIME` Unix timestamp (e.g., 30–60 minutes after planned Montra token launch so Epoch `#1` opens cleanly after initial liquidity & staking):

```bash
export DEPLOYER_PRIVATE_KEY="0x..."
export INITIAL_OWNER="0x..."
export INITIAL_KEEPER="0x..."
export GENESIS_TIME="<UNIX_TIMESTAMP_SECONDS>"
export EPOCH_DURATION="1800"

# Deploy to Elysium Mainnet (99901)
pnpm --filter @radema/contracts deploy:mainnet
```

Verify immediately on Elysium Mainnet Blockscout (`https://elysium.kinetiq.xyz/explorer`):

```bash
pnpm --filter @radema/contracts exec hardhat verify \
  --network elysiumMainnet \
  <MAINNET_VAULT_ADDRESS> \
  <INITIAL_OWNER> \
  <INITIAL_KEEPER> \
  <GENESIS_TIME> \
  1800
```

Fund `<INITIAL_KEEPER>` with a small native `HYPE` gas float (e.g., `0.5–1.0 HYPE`) for automated 30-minute `finalizeEpoch()` transactions.

---

## 5. Launch `$RDMA` on Montra (`7000 / 3000` Native `FeeSplitter`)

Launch `$RDMA` on **Montra** paired against native **`HYPE`** with the `2%` swap fee routed to Montra's native `FeeSplitter`:

| FeeSplitter Parameter | Value | Purpose |
| :--- | :--- | :--- |
| Quote Asset | Native `HYPE` (`address(0)`) | Direct native `HYPE` accrual with zero token-sell pressure |
| Recipient 1 (`7000 bps` / `70%`) | `<MAINNET_VAULT_ADDRESS>` | Immutable `RademaVault` (Alpha rewards, sRDMA TWAB yield, Super-Draw) |
| Recipient 2 (`3000 bps` / `30%`) | `<TEAM_TREASURY_ADDRESS>` | Team, infrastructure, RPC, and optional LLM compute |

Capture the deployed **Montra `FeeSplitter`** address (`MONTRA_SPLITTER_ADDRESS`) and **`$RDMA` ERC-20** address (`RDMA_TOKEN_ADDRESS`) from the launch transaction receipt.

---

## 6. Permanently Lock Montra Config (`configureMontra`)

Execute the irreversible one-time link between `RademaVault` and Montra's `FeeSplitter`:

```bash
export DEPLOYER_PRIVATE_KEY="0x..."
export VAULT_ADDRESS="<MAINNET_VAULT_ADDRESS>"
export MONTRA_SPLITTER_ADDRESS="<MONTRA_SPLITTER_ADDRESS>"

pnpm --filter @radema/contracts configure:mainnet
```

Verify all three post-conditions printed by the script and visible on Blockscout:
1. `configLocked() == true` (cannot ever be modified again).
2. `montraSplitter() == <MONTRA_SPLITTER_ADDRESS>`.
3. `rdmaToken() == <RDMA_TOKEN_ADDRESS>`.

Optionally call `pullMontraFees()` once via the **Verification & Proofs** console after the first swap to verify native `HYPE` flows into `RademaVault.availableReserve()`.

---

## 7. Deploy Web Terminal to Vercel Hobby

1. Connect the repository in Vercel with **Root Directory** set to `apps/web` (or configure monorepo build command `pnpm --filter @radema/web build`).
2. Configure the following Environment Variables in Vercel Project Settings:

```bash
# Public client variables
NEXT_PUBLIC_APP_URL=https://<your-production-domain>
NEXT_PUBLIC_CHAIN_ID=99901
NEXT_PUBLIC_RPC_URL=https://rpc.elysium.kinetiq.xyz
NEXT_PUBLIC_VAULT_ADDRESS=<MAINNET_VAULT_ADDRESS>
NEXT_PUBLIC_MONTRA_SPLITTER_ADDRESS=<MONTRA_SPLITTER_ADDRESS>
NEXT_PUBLIC_RDMA_TOKEN_ADDRESS=<RDMA_TOKEN_ADDRESS>
NEXT_PUBLIC_TEAM_TREASURY_ADDRESS=<TEAM_TREASURY_ADDRESS>

# Server-only secrets (NEVER prefix with NEXT_PUBLIC_)
DATABASE_URL=postgresql://...
VAULT_DEPLOY_BLOCK=<EXACT_VAULT_DEPLOYMENT_BLOCK_NUMBER>
AUTH_SESSION_SECRET=<openssl rand -hex 32>
CRON_SECRET=<openssl rand -hex 32>
KEEPER_PRIVATE_KEY=0x...

# Optional Tier-2 LLM mutators (omit to run purely on Tier-1 deterministic symbolic evolution)
GEMINI_API_KEY=
GROQ_API_KEY=
```

> **Mandatory Settlement Invariants:**
> - `VAULT_DEPLOY_BLOCK` MUST be set to the exact block number where `RademaVault` was deployed (Elysium produces ~10 blocks/sec, so lookback scanning without a deploy block is rejected by the settlement keeper).
> - `AUTH_SESSION_SECRET` signs stateless EIP-191 staker session cookies (`radema_staker_session`) and MUST be at least 32 characters and strictly distinct from `CRON_SECRET` (production fails closed if unset or `< 32` chars).
> - Keep `TRUST_CF_CONNECTING_IP` unset on Railway/direct hosts (set to `1` only if origin traffic is strictly firewall-locked behind Cloudflare).
> - `NEXT_PUBLIC_APP_URL` configures canonical OpenGraph/Twitter metadata URLs (`https://radema.trade`).

3. Deploy and confirm `https://<your-domain>/api/arena` and `https://<your-domain>/api/vault` return `200 OK` with live HyperCore data and `configured: true`.

---

## 8. Enable GitHub Actions 5-Minute Stateless Cron

The workflow `.github/workflows/radema-cron.yml` drives the 5-minute evaluation tick, 10-minute evolutionary mutation cadence (3 mutations per round), and 30-minute epoch settlement automatically at $0 cost.

In GitHub **Settings → Secrets and variables → Actions**, add:
- `RADEMA_APP_URL`: `https://<your-production-domain>` (no trailing slash)
- `CRON_SECRET`: exact same 32-byte secret configured in Vercel

Trigger **Actions → RADEMA 5-Min Engine Tick → Run workflow** manually once and verify HTTP `200` JSON output showing `marketStatus: "LIVE"`.

---

## 9. Pre-Launch Security & OPSEC Checklist

Run every verification gate locally before tagging a production release:

```bash
# 1. Smart contract invariants (29/29)
pnpm --filter @radema/contracts test

# 2. Quantitative engine & settlement invariants (72/72)
pnpm --filter @radema/engine test

# 3. API routes, repository & stream tests (89/89)
pnpm --filter @radema/web test

# 4. Strict TypeScript & Next.js production build
pnpm --filter @radema/web exec tsc --noEmit
pnpm --filter @radema/web build

# 5. Automated OPSEC leak scan (home paths, private keys, non-English strings, authorship)
pnpm opsec
```

### Final Go-Live Sign-Off (Elysium Mainnet `99901` — Live)
- [x] `RademaVault v2` verified on Elysium Blockscout (`0x63c6F9fDA168Ad8A3E1cF28670f1381bD2DdbF5f`, Block `18711827`).
- [x] `configLocked() == true` confirmed after `configureMontra(0x68AfB881C76cD0B1df8623b99faA140F6f13e238)`.
- [x] `7000 / 3000` Montra `FeeSplitter` recipients & Native `HYPE` quote verified on-chain for `$RDMA` (`0x8df2ca4614E00F598833ea486cC9040d4ffcc774`).
- [x] `KEEPER_PRIVATE_KEY` holds gas-only `HYPE` (`0x67ab...33C8`) and is distinct from `INITIAL_OWNER` (`0x3C39...9a3E`) and `TEAM_TREASURY` (`0xedC8...b8df`).
- [x] `AUTH_SESSION_SECRET` (`>= 32` chars, distinct from `CRON_SECRET`) verified in production env and `TRUST_CF_CONNECTING_IP` left unset unless origin-locked to Cloudflare.
- [x] `DATABASE_URL` verified persistent (`ephemeral: false` in `GET /api/arena`).
- [ ] 24/7 `EpochFinalized` watchtower / alerting configured for the 1-hour optimistic veto window *(post-launch ops hardening)*.
- [x] Live Mainnet `pullMontraFees()`, `$RDMA` staking + autonomous 6h passive `HYPE` stream, and on-chain `commitStrategy()` verified end-to-end on `https://radema.trade`.
- [x] `pnpm opsec` passes with `0` violations (`190/190` tests green).
