import { concat, encodeAbiParameters, encodePacked, keccak256 } from 'viem';
import type {
  EpochPayoutEntry,
  EpochSettlement,
  ScoredStrategy,
  SuperDrawWinner,
} from '../types.js';

const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as const;
const WEIGHT_SCALE = 1_000_000_000_000n; // 1e12
const BPS_DENOM = 10_000n;
export const EPOCH_RELEASE_BPS = 1_000n;
const PURE_SKILL_BPS = 2_750n;
const STAKE_BACKED_BPS = 2_750n;
const HOLDER_YIELD_BPS = 3_000n;

export interface StakerWeightInput {
  account: `0x${string}`;
  weightWei: bigint;
}

export interface SettlementInput {
  epochId: number;
  epochEndBlockHash: `0x${string}`;
  vaultBalanceWei: bigint;
  totalUnclaimedAllocatedWei: bigint;
  scoredStrategies: readonly ScoredStrategy[];
  stakers: readonly StakerWeightInput[];
}

export interface MerkleLeafEntry {
  account: `0x${string}`;
  amountWei: bigint;
}

export interface EpochMerkleTree {
  root: `0x${string}`;
  proofs: Record<string, `0x${string}`[]>;
}

function normalizeAddress(addr: `0x${string}`): `0x${string}` {
  return addr.toLowerCase() as `0x${string}`;
}

export function computeEpochLeafHash(
  epochId: number,
  account: `0x${string}`,
  amountWei: bigint,
): `0x${string}` {
  const encoded = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
    [BigInt(epochId), account, amountWei],
  );
  return keccak256(keccak256(encoded));
}

function hashSortedPair(a: `0x${string}`, b: `0x${string}`): `0x${string}` {
  const aLow = a.toLowerCase() as `0x${string}`;
  const bLow = b.toLowerCase() as `0x${string}`;
  return keccak256(concat(aLow <= bLow ? [aLow, bLow] : [bLow, aLow]));
}

/**
 * Builds an OpenZeppelin StandardMerkleTree-compatible double-hashed Merkle tree
 * matching RademaVault.sol's `keccak256(bytes.concat(keccak256(abi.encode(epochId, account, amount))))`
 * and `MerkleProof.verifyCalldata`.
 */
export function buildEpochMerkleTree(
  epochId: number,
  entries: readonly MerkleLeafEntry[],
): EpochMerkleTree {
  const filtered = entries.filter((e) => e.amountWei > 0n);
  if (filtered.length === 0) {
    return { root: ZERO_BYTES32, proofs: {} };
  }

  const hashed = filtered.map((entry) => ({
    account: normalizeAddress(entry.account),
    hash: computeEpochLeafHash(epochId, entry.account, entry.amountWei).toLowerCase() as `0x${string}`,
  }));

  // Sort leaves ascending by hash (matches @openzeppelin/merkle-tree StandardMerkleTree default)
  hashed.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const n = hashed.length;
  const tree = new Array<`0x${string}`>(2 * n - 1);
  for (let i = 0; i < n; i += 1) {
    tree[tree.length - 1 - i] = hashed[i]!.hash;
  }
  for (let i = tree.length - 1 - n; i >= 0; i -= 1) {
    tree[i] = hashSortedPair(tree[2 * i + 1]!, tree[2 * i + 2]!);
  }

  const proofs: Record<string, `0x${string}`[]> = {};
  for (let i = 0; i < n; i += 1) {
    const proof: `0x${string}`[] = [];
    let idx = tree.length - 1 - i;
    while (idx > 0) {
      const sibling = idx % 2 === 1 ? idx + 1 : idx - 1;
      proof.push(tree[sibling]!);
      idx = Math.floor((idx - 1) / 2);
    }
    proofs[hashed[i]!.account] = proof;
  }

  return {
    root: tree[0]!,
    proofs,
  };
}

export function verifyEpochMerkleProof(params: {
  epochId: number;
  account: `0x${string}`;
  amountWei: bigint;
  proof: readonly `0x${string}`[];
  root: `0x${string}`;
}): boolean {
  const { epochId, account, amountWei, proof, root } = params;
  if (amountWei <= 0n || root.toLowerCase() === ZERO_BYTES32) {
    return false;
  }
  let computed = computeEpochLeafHash(epochId, account, amountWei);
  for (let i = 0; i < proof.length; i += 1) {
    computed = hashSortedPair(computed, proof[i]!);
  }
  return computed.toLowerCase() === root.toLowerCase();
}

export function settleEpoch(params: SettlementInput): EpochSettlement {
  const {
    epochId,
    epochEndBlockHash,
    vaultBalanceWei,
    totalUnclaimedAllocatedWei,
    scoredStrategies,
    stakers,
  } = params;

  const availableReserveWei =
    vaultBalanceWei > totalUnclaimedAllocatedWei
      ? vaultBalanceWei - totalUnclaimedAllocatedWei
      : 0n;
  const epochBudgetWei = (availableReserveWei * EPOCH_RELEASE_BPS) / BPS_DENOM;

  // Nominal 4-bucket budget split (27.5% / 27.5% / 30% / 15%)
  const nominalPureSkillWei = (epochBudgetWei * PURE_SKILL_BPS) / BPS_DENOM;
  const nominalStakeBackedWei = (epochBudgetWei * STAKE_BACKED_BPS) / BPS_DENOM;
  let holderYieldPoolWei = (epochBudgetWei * HOLDER_YIELD_BPS) / BPS_DENOM;
  let superDrawPoolWei =
    epochBudgetWei - nominalPureSkillWei - nominalStakeBackedWei - holderYieldPoolWei;

  // Normalize & aggregate positive-weight stakers sorted by lowercase address ascending
  const stakerMap = new Map<`0x${string}`, bigint>();
  for (const s of stakers) {
    if (s.weightWei <= 0n) {
      continue;
    }
    const addr = normalizeAddress(s.account);
    stakerMap.set(addr, (stakerMap.get(addr) ?? 0n) + s.weightWei);
  }
  const sortedStakers: Array<{ account: `0x${string}`; weightWei: bigint }> = Array.from(
    stakerMap.entries(),
  )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([account, weightWei]) => ({ account, weightWei }));

  let totalStakerWeightWei = 0n;
  for (const s of sortedStakers) {
    totalStakerWeightWei += s.weightWei;
  }

  // Strictly eligible active strategies: origin === 'user' with wallet and qualityScore > 0
  const activeWeighted: Array<{
    account: `0x${string}`;
    skillWeight: bigint;
    stakeWeight: bigint;
  }> = [];

  let totalSkillWeight = 0n;
  let totalStakeWeight = 0n;

  for (const scored of scoredStrategies) {
    if (
      scored.genome.origin !== 'user' ||
      !scored.genome.wallet ||
      !scored.passedGate ||
      scored.qualityScore <= 0
    ) {
      continue;
    }

    const account = normalizeAddress(scored.genome.wallet);
    const rawSkill = scored.uniqueness * Math.pow(scored.qualityScore, 1.5);
    const skillWeight =
      Number.isFinite(rawSkill) && rawSkill > 0 ? BigInt(Math.round(rawSkill * 1e12)) : 0n;

    const holderWeightWei = stakerMap.get(account) ?? 0n;
    const rawStakeFactor = scored.uniqueness * scored.qualityScore;
    const stakeFactorScaled =
      Number.isFinite(rawStakeFactor) && rawStakeFactor > 0
        ? BigInt(Math.round(rawStakeFactor * 1e12))
        : 0n;
    const stakeWeight =
      holderWeightWei > 0n && stakeFactorScaled > 0n
        ? (holderWeightWei * stakeFactorScaled) / WEIGHT_SCALE
        : 0n;

    totalSkillWeight += skillWeight;
    totalStakeWeight += stakeWeight;
    activeWeighted.push({ account, skillWeight, stakeWeight });
  }

  // Empty-Bucket 50/50 Fallback for active tracks
  let activeSkillPoolWei = nominalPureSkillWei;
  let activeStakePoolWei = nominalStakeBackedWei;
  let emptyActiveFallbackApplied = false;

  if (totalSkillWeight === 0n) {
    if (activeSkillPoolWei > 0n) {
      emptyActiveFallbackApplied = true;
      const rollToHolders = activeSkillPoolWei / 2n;
      const toYield = (rollToHolders * 2n) / 3n;
      const toDraw = rollToHolders - toYield;
      holderYieldPoolWei += toYield;
      superDrawPoolWei += toDraw;
    }
    activeSkillPoolWei = 0n;
  }

  if (totalStakeWeight === 0n) {
    if (activeStakePoolWei > 0n) {
      emptyActiveFallbackApplied = true;
      const rollToHolders = activeStakePoolWei / 2n;
      const toYield = (rollToHolders * 2n) / 3n;
      const toDraw = rollToHolders - toYield;
      holderYieldPoolWei += toYield;
      superDrawPoolWei += toDraw;
    }
    activeStakePoolWei = 0n;
  }

  if (totalStakerWeightWei === 0n) {
    holderYieldPoolWei = 0n;
    superDrawPoolWei = 0n;
  }

  // Accumulate per-wallet payouts across all 4 tracks
  const ledger = new Map<
    `0x${string}`,
    {
      activeSkillWei: bigint;
      activeStakeWei: bigint;
      holderYieldWei: bigint;
      superDrawWei: bigint;
    }
  >();

  const getBucket = (account: `0x${string}`) => {
    let row = ledger.get(account);
    if (!row) {
      row = {
        activeSkillWei: 0n,
        activeStakeWei: 0n,
        holderYieldWei: 0n,
        superDrawWei: 0n,
      };
      ledger.set(account, row);
    }
    return row;
  };

  if (totalSkillWeight > 0n && activeSkillPoolWei > 0n) {
    for (const item of activeWeighted) {
      if (item.skillWeight > 0n) {
        const share = (activeSkillPoolWei * item.skillWeight) / totalSkillWeight;
        if (share > 0n) {
          getBucket(item.account).activeSkillWei += share;
        }
      }
    }
  }

  if (totalStakeWeight > 0n && activeStakePoolWei > 0n) {
    for (const item of activeWeighted) {
      if (item.stakeWeight > 0n) {
        const share = (activeStakePoolWei * item.stakeWeight) / totalStakeWeight;
        if (share > 0n) {
          getBucket(item.account).activeStakeWei += share;
        }
      }
    }
  }

  if (totalStakerWeightWei > 0n && holderYieldPoolWei > 0n) {
    for (const staker of sortedStakers) {
      const share = (holderYieldPoolWei * staker.weightWei) / totalStakerWeightWei;
      if (share > 0n) {
        getBucket(staker.account).holderYieldWei += share;
      }
    }
  }

  // Deterministic 1-3 winner Super-Draw without replacement
  const superDrawWinners: SuperDrawWinner[] = [];
  if (sortedStakers.length > 0 && superDrawPoolWei > 0n && totalStakerWeightWei > 0n) {
    const shares: readonly bigint[] =
      sortedStakers.length < 10 ? [10_000n] : [6_000n, 2_500n, 1_500n];
    const pool = sortedStakers.map((s) => ({ ...s }));
    let remainingTotalWeight = totalStakerWeightWei;

    for (let drawIndex = 0; drawIndex < shares.length; drawIndex += 1) {
      if (pool.length === 0 || remainingTotalWeight <= 0n) {
        break;
      }
      const entropy = keccak256(
        encodePacked(
          ['bytes32', 'uint256', 'uint256'],
          [epochEndBlockHash, BigInt(epochId), BigInt(drawIndex)],
        ),
      );
      const ticket = BigInt(entropy) % remainingTotalWeight;

      let cumulative = 0n;
      let winnerIdx = pool.length - 1;
      for (let idx = 0; idx < pool.length; idx += 1) {
        cumulative += pool[idx]!.weightWei;
        if (cumulative > ticket) {
          winnerIdx = idx;
          break;
        }
      }

      const winner = pool.splice(winnerIdx, 1)[0]!;
      remainingTotalWeight -= winner.weightWei;

      const prize = (superDrawPoolWei * shares[drawIndex]!) / BPS_DENOM;
      if (prize > 0n) {
        getBucket(winner.account).superDrawWei += prize;
        superDrawWinners.push({
          account: winner.account,
          amountWei: prize,
          rank: drawIndex + 1,
        });
      }
    }
  }

  // Aggregate sorted positive payout entries & build unified double-hashed Merkle tree
  const entries: EpochPayoutEntry[] = [];
  let totalEpochPayoutWei = 0n;

  const sortedAccounts = Array.from(ledger.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const account of sortedAccounts) {
    const row = ledger.get(account)!;
    const amountWei =
      row.activeSkillWei + row.activeStakeWei + row.holderYieldWei + row.superDrawWei;
    if (amountWei > 0n) {
      entries.push({
        account,
        amountWei,
        activeSkillWei: row.activeSkillWei,
        activeStakeWei: row.activeStakeWei,
        holderYieldWei: row.holderYieldWei,
        superDrawWei: row.superDrawWei,
      });
      totalEpochPayoutWei += amountWei;
    }
  }

  const { root, proofs } = buildEpochMerkleTree(epochId, entries);
  const unallocatedReserveWei =
    epochBudgetWei > totalEpochPayoutWei ? epochBudgetWei - totalEpochPayoutWei : 0n;

  return {
    epochId,
    epochEndBlockHash,
    epochBudgetWei,
    totalEpochPayoutWei,
    unallocatedReserveWei,
    activeSkillPoolWei,
    activeStakePoolWei,
    holderYieldPoolWei,
    superDrawPoolWei,
    emptyActiveFallbackApplied,
    superDrawWinners,
    entries,
    merkleRoot: root,
    proofs,
  };
}
