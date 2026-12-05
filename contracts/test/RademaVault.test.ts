import { expect } from "chai";
import hre from "hardhat";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import {
  getAddress,
  keccak256,
  parseEther,
  toBytes,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";

const EPOCH_DURATION = 1_800n; // 30 minutes
const DWELL_MATURITY = 14_400n; // 4 hours
const KEEPER_TIMELOCK = 86_400n; // 24 hours
const STREAM_DURATION = 21_600n; // 6 hours
const OPTIMISTIC_CLAIM_DELAY = 3_600n; // 1 hour
const BPS_DENOMINATOR = 10_000n;
const MAX_EPOCH_BPS = 1_500n;
const PASSIVE_FEE_BPS = 3_000n;
const ARENA_FEE_BPS = BPS_DENOMINATOR - PASSIVE_FEE_BPS;

function dwellIntegralDelta(bal: bigint, entry: bigint, t0: bigint, t1: bigint): bigint {
  if (bal === 0n || t1 <= t0) return 0n;
  const maturityTs = entry + DWELL_MATURITY;
  let delta = 0n;

  const a = t0 > entry ? t0 : entry;
  const b = t1 < maturityTs ? t1 : maturityTs;
  if (b > a) {
    delta += bal * (a - entry + (b - entry)) * (b - a);
  }

  const c = t0 > maturityTs ? t0 : maturityTs;
  if (t1 > c) {
    delta += 2n * DWELL_MATURITY * bal * (t1 - c);
  }

  return delta;
}

async function expectRevertWithError(
  action: Promise<unknown>,
  expectedError: string
): Promise<void> {
  let failed = false;
  try {
    await action;
  } catch (err) {
    failed = true;
    const message = err instanceof Error ? err.message : String(err);
    expect(
      message,
      `Expected revert containing "${expectedError}", got: ${message}`
    ).to.include(expectedError);
  }
  expect(failed, `Expected transaction to revert with "${expectedError}", but it succeeded`).to.equal(
    true
  );
}

async function getLatestTimestamp(): Promise<bigint> {
  const publicClient = await hre.viem.getPublicClient();
  const block = await publicClient.getBlock();
  return block.timestamp;
}

async function setNextTimestamp(targetTimestamp: bigint): Promise<void> {
  const testClient = await hre.viem.getTestClient();
  await testClient.setNextBlockTimestamp({ timestamp: targetTimestamp });
}

async function mineAtTimestamp(targetTimestamp: bigint): Promise<void> {
  const testClient = await hre.viem.getTestClient();
  await testClient.setNextBlockTimestamp({ timestamp: targetTimestamp });
  await testClient.mine({ blocks: 1 });
}

async function deployConfiguredFixture() {
  const walletClients = await hre.viem.getWalletClients();
  const [owner, keeper, alice, bob, carol, stranger] = walletClients;
  const publicClient = await hre.viem.getPublicClient();

  const now = await getLatestTimestamp();
  const genesisTime = now + 3_600n;

  const vault = await hre.viem.deployContract("RademaVault", [
    owner.account.address,
    keeper.account.address,
    genesisTime,
    EPOCH_DURATION,
  ]);

  const rdma = await hre.viem.deployContract("MockERC20", ["RADEMA", "RDMA"]);
  const splitter = await hre.viem.deployContract("MockFeeSplitter", [
    rdma.address,
    zeroAddress,
    [vault.address],
  ]);

  await vault.write.configureMontra([splitter.address], { account: owner.account });

  return {
    owner,
    keeper,
    alice,
    bob,
    carol,
    stranger,
    walletClients,
    publicClient,
    vault,
    rdma,
    splitter,
    genesisTime,
  };
}

describe("RademaVault Security & Invariant Suite", function () {
  it("1. enforces constructor validation and 1-indexed epoch clock", async function () {
    const [owner, keeper] = await hre.viem.getWalletClients();
    const now = await getLatestTimestamp();
    const genesisTime = now + 1_000n;

    await expectRevertWithError(
      hre.viem.deployContract("RademaVault", [
        zeroAddress,
        keeper.account.address,
        genesisTime,
        EPOCH_DURATION,
      ]),
      "OwnableInvalidOwner"
    );

    await expectRevertWithError(
      hre.viem.deployContract("RademaVault", [
        owner.account.address,
        zeroAddress,
        genesisTime,
        EPOCH_DURATION,
      ]),
      "InvalidKeeper"
    );

    await expectRevertWithError(
      hre.viem.deployContract("RademaVault", [
        owner.account.address,
        keeper.account.address,
        0n,
        EPOCH_DURATION,
      ]),
      "InvalidGenesisTime"
    );

    await expectRevertWithError(
      hre.viem.deployContract("RademaVault", [
        owner.account.address,
        keeper.account.address,
        genesisTime,
        59n,
      ]),
      "InvalidEpochDuration"
    );

    await expectRevertWithError(
      hre.viem.deployContract("RademaVault", [
        owner.account.address,
        keeper.account.address,
        genesisTime,
        7n * 86_400n + 1n,
      ]),
      "InvalidEpochDuration"
    );

    const vault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      genesisTime,
      EPOCH_DURATION,
    ]);

    expect(await vault.read.currentEpochId()).to.equal(0n);
    expect(await vault.read.epochStartTime([1n])).to.equal(genesisTime);
    expect(await vault.read.epochEndTime([1n])).to.equal(genesisTime + EPOCH_DURATION);

    await expectRevertWithError(vault.read.epochStartTime([0n]), "InvalidEpochId");
    await expectRevertWithError(vault.read.epochEndTime([0n]), "InvalidEpochId");

    await mineAtTimestamp(genesisTime);
    expect(await vault.read.currentEpochId()).to.equal(1n);

    await mineAtTimestamp(genesisTime + EPOCH_DURATION - 1n);
    expect(await vault.read.currentEpochId()).to.equal(1n);

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);
    expect(await vault.read.currentEpochId()).to.equal(2n);
  });

  it("2. enforces one-time configureMontra checks and locks permanently", async function () {
    const [owner, keeper, stranger] = await hre.viem.getWalletClients();
    const now = await getLatestTimestamp();
    const genesisTime = now + 1_000n;

    const vault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      genesisTime,
      EPOCH_DURATION,
    ]);
    const rdma = await hre.viem.deployContract("MockERC20", ["RADEMA", "RDMA"]);

    // Non-owner rejected
    await expectRevertWithError(
      vault.write.configureMontra([stranger.account.address], {
        account: stranger.account,
      }),
      "OwnableUnauthorizedAccount"
    );

    // Zero address and EOA rejected
    await expectRevertWithError(
      vault.write.configureMontra([zeroAddress], { account: owner.account }),
      "InvalidSplitter"
    );
    await expectRevertWithError(
      vault.write.configureMontra([stranger.account.address], { account: owner.account }),
      "InvalidSplitter"
    );

    // Non-native quote rejected
    const badQuoteSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      rdma.address,
      rdma.address,
      [vault.address],
    ]);
    await expectRevertWithError(
      vault.write.configureMontra([badQuoteSplitter.address], { account: owner.account }),
      "NonNativeQuote"
    );

    // Vault missing from recipients rejected
    const missingRecipientSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      rdma.address,
      zeroAddress,
      [owner.account.address],
    ]);
    await expectRevertWithError(
      vault.write.configureMontra([missingRecipientSplitter.address], { account: owner.account }),
      "VaultNotRecipient"
    );

    // Invalid token address (zero or EOA) rejected
    const eoaTokenSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      stranger.account.address,
      zeroAddress,
      [vault.address],
    ]);
    await expectRevertWithError(
      vault.write.configureMontra([eoaTokenSplitter.address], { account: owner.account }),
      "InvalidToken"
    );

    // Valid splitter succeeds and locks forever
    const validSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      rdma.address,
      zeroAddress,
      [owner.account.address, vault.address],
    ]);
    await vault.write.configureMontra([validSplitter.address], { account: owner.account });

    expect(await vault.read.configLocked()).to.equal(true);
    expect(getAddress(await vault.read.montraSplitter())).to.equal(
      getAddress(validSplitter.address)
    );
    expect(getAddress(await vault.read.rdmaToken())).to.equal(getAddress(rdma.address));

    await expectRevertWithError(
      vault.write.configureMontra([validSplitter.address], { account: owner.account }),
      "ConfigAlreadyLocked"
    );
  });

  it("3. allows permissionless pullMontraFees even when distribute() reverts and returns 0 when owed == 0", async function () {
    const [owner, keeper, stranger] = await hre.viem.getWalletClients();
    const publicClient = await hre.viem.getPublicClient();
    const now = await getLatestTimestamp();

    const unconfiguredVault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      now + 1_000n,
      EPOCH_DURATION,
    ]);
    await expectRevertWithError(
      unconfiguredVault.write.pullMontraFees({ account: stranger.account }),
      "NotConfigured"
    );

    const { vault, splitter } = await deployConfiguredFixture();

    // When owed == 0, pullMontraFees returns 0 cleanly
    const zeroSim = await vault.simulate.pullMontraFees({ account: stranger.account.address });
    expect(zeroSim.result).to.equal(0n);
    await vault.write.pullMontraFees({ account: stranger.account });
    expect(await publicClient.getBalance({ address: vault.address })).to.equal(0n);

    // Force distribute() to revert, fund splitter and set owed amount
    const feeAmount = parseEther("5");
    await splitter.write.setRevertOnDistribute([true]);
    await owner.sendTransaction({ to: splitter.address, value: feeAmount });
    await splitter.write.setOwed([vault.address, feeAmount]);

    // Permissionless stranger pulls fees despite distribute() reverting
    const pullSim = await vault.simulate.pullMontraFees({ account: stranger.account.address });
    expect(pullSim.result).to.equal(feeAmount);

    await vault.write.pullMontraFees({ account: stranger.account });
    expect(await publicClient.getBalance({ address: vault.address })).to.equal(feeAmount);
    const expectedPassive = (feeAmount * PASSIVE_FEE_BPS) / BPS_DENOMINATOR;
    const expectedArena = feeAmount - expectedPassive;
    expect(await vault.read.availableReserve()).to.equal(expectedArena);
    expect(await vault.read.accountedArenaReserve()).to.equal(expectedArena);
    expect(await vault.read.passivePoolReserved()).to.equal(expectedPassive);
  });

  it("4. enforces stake/unstake guards, rejects fee-on-transfer tokens, and allows zero-lockup unstake", async function () {
    const [owner, keeper, alice] = await hre.viem.getWalletClients();
    const now = await getLatestTimestamp();

    const unconfiguredVault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      now + 1_000n,
      EPOCH_DURATION,
    ]);
    await expectRevertWithError(
      unconfiguredVault.write.stake([parseEther("10")], { account: alice.account }),
      "NotConfigured"
    );

    // Fee-on-transfer token must revert on stake
    const fotVault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      now + 1_000n,
      EPOCH_DURATION,
    ]);
    const fotToken = await hre.viem.deployContract("MockFeeOnTransferERC20", [
      "FeeToken",
      "FOT",
      100n,
    ]);
    const fotSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      fotToken.address,
      zeroAddress,
      [fotVault.address],
    ]);
    await fotVault.write.configureMontra([fotSplitter.address], { account: owner.account });
    await fotToken.write.mint([alice.account.address, parseEther("1000")]);
    await fotToken.write.approve([fotVault.address, parseEther("1000")], {
      account: alice.account,
    });
    await expectRevertWithError(
      fotVault.write.stake([parseEther("100")], { account: alice.account }),
      "FeeOnTransferNotSupported"
    );

    // Standard vault guards + immediate zero-lockup unstake
    const { vault, rdma } = await deployConfiguredFixture();
    await rdma.write.mint([alice.account.address, parseEther("500")]);
    await rdma.write.approve([vault.address, parseEther("500")], { account: alice.account });

    await expectRevertWithError(
      vault.write.stake([0n], { account: alice.account }),
      "ZeroAmount"
    );
    await expectRevertWithError(
      vault.write.unstake([0n], { account: alice.account }),
      "ZeroAmount"
    );
    await expectRevertWithError(
      vault.write.unstake([1n], { account: alice.account }),
      "InsufficientStake"
    );

    const amount = parseEther("500");
    await vault.write.stake([amount], { account: alice.account });
    expect(await vault.read.stakedBalanceOf([alice.account.address])).to.equal(amount);
    expect(await vault.read.totalStaked()).to.equal(amount);

    await expectRevertWithError(
      vault.write.unstake([amount + 1n], { account: alice.account }),
      "InsufficientStake"
    );

    // Immediate unstake with zero lockup
    await vault.write.unstake([amount], { account: alice.account });
    expect(await vault.read.stakedBalanceOf([alice.account.address])).to.equal(0n);
    expect(await vault.read.totalStaked()).to.equal(0n);
    expect(await rdma.read.balanceOf([alice.account.address])).to.equal(amount);
  });

  it("5. computes exact TWAB checkpoints with post-epoch mutation immunity, event replay parity, and preserved weightedEntryTime on partial unstake", async function () {
    const { vault, rdma, alice, genesisTime, publicClient } = await deployConfiguredFixture();

    const stake1 = parseEther("1000");
    const stake2 = parseEther("3000");
    const partialUnstake = parseEther("1500");
    await rdma.write.mint([alice.account.address, parseEther("10000")]);
    await rdma.write.approve([vault.address, parseEther("10000")], { account: alice.account });

    const tStake1 = genesisTime - 1_000n;
    await setNextTimestamp(tStake1);
    await vault.write.stake([stake1], { account: alice.account });

    const tStake2 = genesisTime + 450n; // +7.5m into epoch 1
    await setNextTimestamp(tStake2);
    await vault.write.stake([stake2], { account: alice.account });

    const cpAfterStake2 = await vault.read.checkpointAt([alice.account.address, 1n]);
    const expectedEntryAfterStake2 =
      (stake1 * tStake1 + stake2 * tStake2 + (stake1 + stake2) - 1n) / (stake1 + stake2);
    expect(cpAfterStake2.weightedEntryTime).to.equal(expectedEntryAfterStake2);

    const tPartial = genesisTime + 1_350n; // +22.5m into epoch 1
    await setNextTimestamp(tPartial);
    await vault.write.unstake([partialUnstake], { account: alice.account });

    // Partial unstake preserves weightedEntryTime unchanged
    const cpAfterPartial = await vault.read.checkpointAt([alice.account.address, 2n]);
    expect(cpAfterPartial.weightedEntryTime).to.equal(expectedEntryAfterStake2);
    expect(cpAfterPartial.balance).to.equal(stake1 + stake2 - partialUnstake);

    // Epoch 1 ends at genesisTime + 1800
    const tEnd1 = genesisTime + EPOCH_DURATION;
    await expectRevertWithError(
      vault.read.twabAt([alice.account.address, tEnd1 + 100n]),
      "FutureTimestamp"
    );

    await mineAtTimestamp(tEnd1);
    const [weightBefore, twabBefore, maturityBefore] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      1n,
    ]);

    // Expected TWAB:
    // [tStart, tStart+450]: 1000 * 450
    // [tStart+450, tStart+1350]: 4000 * 900
    // [tStart+1350, tStart+1800]: 2500 * 450
    const expectedIntegralDelta =
      stake1 * 450n + (stake1 + stake2) * 900n + (stake1 + stake2 - partialUnstake) * 450n;
    const expectedTwab = expectedIntegralDelta / EPOCH_DURATION;
    expect(twabBefore).to.equal(expectedTwab);

    // Post-epoch mutations MUST NOT change Epoch 1 weight or TWAB
    await setNextTimestamp(tEnd1 + 500n);
    await vault.write.stake([parseEther("5000")], { account: alice.account });
    await setNextTimestamp(tEnd1 + 1_000n);
    await vault.write.unstake([parseEther("7500")], { account: alice.account });

    const [weightAfter, twabAfter, maturityAfter] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      1n,
    ]);
    expect(weightAfter).to.equal(weightBefore);
    expect(twabAfter).to.equal(twabBefore);
    expect(maturityAfter).to.equal(maturityBefore);

    // Verify exact parity with Staked/Unstaked event replay
    const stakedLogs = await vault.getEvents.Staked(
      { user: alice.account.address },
      { fromBlock: 0n }
    );
    const unstakedLogs = await vault.getEvents.Unstaked(
      { user: alice.account.address },
      { fromBlock: 0n }
    );
    expect(stakedLogs.length).to.equal(3);
    expect(unstakedLogs.length).to.equal(2);
    type ReplayPoint = {
      timestamp: bigint;
      balance: bigint;
      weightedEntryTime: bigint;
      twabIntegral: bigint;
      dwellWeightedIntegral: bigint;
      blockNumber: bigint;
      logIndex: number;
    };
    const replayPoints: ReplayPoint[] = [];
    for (const log of [...stakedLogs, ...unstakedLogs]) {
      replayPoints.push({
        timestamp: log.args.timestamp!,
        balance: log.args.newBalance!,
        weightedEntryTime: log.args.weightedEntryTime!,
        twabIntegral: log.args.twabIntegral!,
        dwellWeightedIntegral: 0n,
        blockNumber: log.blockNumber,
        logIndex: log.logIndex,
      });
    }
    replayPoints.sort((a, b) =>
      a.blockNumber !== b.blockNumber
        ? Number(a.blockNumber - b.blockNumber)
        : a.logIndex - b.logIndex
    );
    for (let i = 1; i < replayPoints.length; i++) {
      const prev = replayPoints[i - 1];
      replayPoints[i].dwellWeightedIntegral =
        prev.dwellWeightedIntegral +
        dwellIntegralDelta(prev.balance, prev.weightedEntryTime, prev.timestamp, replayPoints[i].timestamp);
    }

    const evalReplayIntegral = (ts: bigint): { integral: bigint; dwellIntegral: bigint } => {
      let chosen: ReplayPoint | undefined;
      for (const pt of replayPoints) {
        if (pt.timestamp <= ts) chosen = pt;
      }
      if (!chosen) return { integral: 0n, dwellIntegral: 0n };
      return {
        integral: chosen.twabIntegral + chosen.balance * (ts - chosen.timestamp),
        dwellIntegral:
          chosen.dwellWeightedIntegral +
          dwellIntegralDelta(chosen.balance, chosen.weightedEntryTime, chosen.timestamp, ts),
      };
    };

    const startSnap = evalReplayIntegral(genesisTime);
    const endSnap = evalReplayIntegral(tEnd1);
    const replayedTwab = (endSnap.integral - startSnap.integral) / EPOCH_DURATION;
    const replayedWeight =
      (endSnap.dwellIntegral - startSnap.dwellIntegral) / (2n * DWELL_MATURITY * EPOCH_DURATION);
    const replayedMaturity = (replayedWeight * BPS_DENOMINATOR) / replayedTwab;

    expect(replayedTwab).to.equal(twabAfter);
    expect(replayedWeight).to.equal(weightAfter);
    expect(replayedMaturity).to.equal(maturityAfter);
    expect((await publicClient.getBlockNumber()) > 0n).to.equal(true);
  });

  it("6. freezes dwell at full-unstake timestamp (exact continuous ramp) and resets on fresh re-stake", async function () {
    const { vault, rdma, alice, genesisTime } = await deployConfiguredFixture();

    const amount = parseEther("10000");
    await rdma.write.mint([alice.account.address, amount]);
    await rdma.write.approve([vault.address, amount * 2n], { account: alice.account });

    await setNextTimestamp(genesisTime);
    await vault.write.stake([amount], { account: alice.account });

    // Full exit 7.5 min (450s) into the 30-minute epoch
    const tExit = genesisTime + 450n;
    await setNextTimestamp(tExit);
    await vault.write.unstake([amount], { account: alice.account });

    // Checkpoint retains weightedEntryTime == genesisTime even at balance == 0
    const exitCp = await vault.read.checkpointAt([alice.account.address, 1n]);
    expect(exitCp.balance).to.equal(0n);
    expect(exitCp.weightedEntryTime).to.equal(genesisTime);

    const [curBal, curEntry, curMat] = await vault.read.currentDwellProgress([
      alice.account.address,
    ]);
    expect(curBal).to.equal(0n);
    expect(curEntry).to.equal(0n);
    expect(curMat).to.equal(0n);

    // Advance past epoch end and verify exact ramp integral over [0, 450] (avg dwell = 225s = 156 bps)
    const tEnd = genesisTime + EPOCH_DURATION;
    await mineAtTimestamp(tEnd);
    const [weight, twab, maturityBps] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      1n,
    ]);

    const expectedTwab = (amount * 450n) / EPOCH_DURATION;
    const expectedDwellDelta = dwellIntegralDelta(amount, genesisTime, genesisTime, tExit);
    const expectedWeight = expectedDwellDelta / (2n * DWELL_MATURITY * EPOCH_DURATION);
    const expectedMaturity = (expectedWeight * BPS_DENOMINATOR) / expectedTwab; // 156 bps

    expect(twab).to.equal(expectedTwab);
    expect(weight).to.equal(expectedWeight);
    expect(maturityBps).to.equal(expectedMaturity);

    // Fresh re-stake resets weightedEntryTime to new stake timestamp
    const tRestake = tEnd + 600n;
    await setNextTimestamp(tRestake);
    await vault.write.stake([amount], { account: alice.account });
    const restakeCp = await vault.read.checkpointAt([alice.account.address, 2n]);
    expect(restakeCp.weightedEntryTime).to.equal(tRestake);
  });

  it("7. neutralizes 10s flash-loan sniping (<0.07% dwell / <1e-5 weight) and 100-day dwell laundering (~1% maturity)", async function () {
    const { vault, rdma, alice, bob, genesisTime } = await deployConfiguredFixture();

    const sniperStake = parseEther("100000");
    await rdma.write.mint([alice.account.address, sniperStake]);
    await rdma.write.approve([vault.address, sniperStake], { account: alice.account });

    // Part A: 10-second sniper inside Epoch 1
    await setNextTimestamp(genesisTime + 100n);
    await vault.write.stake([sniperStake], { account: alice.account });
    await setNextTimestamp(genesisTime + 110n);
    await vault.write.unstake([sniperStake], { account: alice.account });

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);
    const [sniperWeight, , sniperMaturityBps] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      1n,
    ]);
    // Dwell maturity < 0.07% (7 bps) and effective weight strictly less than 1e-5 of principal
    expect(sniperMaturityBps < 7n).to.equal(true);
    expect(sniperWeight * 100_000n < sniperStake).to.equal(true);

    // Part B: 100-day 1k RDMA holder laundering 99k RDMA 1s before an epoch end
    const dustStake = parseEther("1000");
    const whaleTopUp = parseEther("99000");
    await rdma.write.mint([bob.account.address, dustStake + whaleTopUp]);
    await rdma.write.approve([vault.address, dustStake + whaleTopUp], { account: bob.account });

    await vault.write.stake([dustStake], { account: bob.account });

    // Advance 100 days (4,800 epochs of 30 minutes)
    const targetEpochId = 4_802n;
    const targetEpochEnd = await vault.read.epochEndTime([targetEpochId]);
    await setNextTimestamp(targetEpochEnd - 1n);
    await vault.write.stake([whaleTopUp], { account: bob.account });

    await mineAtTimestamp(targetEpochEnd);

    // Live dwell progress is clamped to ~1% (100 bps), NOT 100% (10000 bps)
    const [, , liveMaturityBps] = await vault.read.currentDwellProgress([bob.account.address]);
    expect(liveMaturityBps >= 95n && liveMaturityBps <= 105n).to.equal(true);

    // Exact integral preserves mature 1k RDMA from [tStart, tEnd-1] while clamping 99k top-up to ~1% (~0.56 RDMA, NOT ~55.56 RDMA)
    const [bobWeight] = await vault.read.holderWeightForEpoch([bob.account.address, targetEpochId]);
    const matureBaseline = (dustStake * (EPOCH_DURATION - 1n)) / EPOCH_DURATION;
    const topUpGain = bobWeight - matureBaseline;
    expect(topUpGain < parseEther("1")).to.equal(true);

    // Over the full following epoch holding all 100k RDMA, average maturity ramps from ~1% to ~13.5% (~725 bps), NOT 100%
    const nextEpochId = targetEpochId + 1n;
    await mineAtTimestamp(await vault.read.epochEndTime([nextEpochId]));
    const [, , nextEpochMaturityBps] = await vault.read.holderWeightForEpoch([
      bob.account.address,
      nextEpochId,
    ]);
    expect(nextEpochMaturityBps >= 700n && nextEpochMaturityBps <= 750n).to.equal(true);
  });

  it("8. guarantees linear Sybil split invariance across 1 vs 5 vs 20 wallets", async function () {
    const { vault, rdma, owner, genesisTime } = await deployConfiguredFixture();
    const walletClients = await hre.viem.getWalletClients();
    const testClient = await hre.viem.getTestClient();
    const publicClient = await hre.viem.getPublicClient();

    // Ensure we have 1 + 5 + 20 = 26 distinct wallets (Hardhat default provides 20, so test 1 vs 5 vs 14 or fund 20 fresh accounts)
    // Hardhat provides 20 accounts by default; let's create 20 dedicated Sybil signers by impersonating deterministic addresses funded with ETH.
    const makeDeterministicAddress = (idx: number): Address =>
      getAddress(`0x000000000000000000000000000000000000${(0x2000 + idx).toString(16)}`);

    const singleAddr = walletClients[2].account.address;
    const fiveAddrs = Array.from({ length: 5 }, (_, i) => makeDeterministicAddress(i + 1));
    const twentyAddrs = Array.from({ length: 20 }, (_, i) => makeDeterministicAddress(i + 100));

    const totalStake = parseEther("100000");
    const fiveShare = totalStake / 5n;
    const twentyShare = totalStake / 20n;

    await rdma.write.mint([singleAddr, totalStake]);
    await rdma.write.approve([vault.address, totalStake], { account: singleAddr });

    for (const addr of fiveAddrs) {
      await owner.sendTransaction({ to: addr, value: parseEther("1") });
      await testClient.impersonateAccount({ address: addr });
      await rdma.write.mint([addr, fiveShare]);
      await rdma.write.approve([vault.address, fiveShare], { account: addr });
    }
    for (const addr of twentyAddrs) {
      await owner.sendTransaction({ to: addr, value: parseEther("1") });
      await testClient.impersonateAccount({ address: addr });
      await rdma.write.mint([addr, twentyShare]);
      await rdma.write.approve([vault.address, twentyShare], { account: addr });
    }

    // Batch all 1 + 5 + 20 stakes at the exact same timestamp inside a single block
    await testClient.setAutomine(false);
    const txHashes: Hex[] = [];
    txHashes.push(await vault.write.stake([totalStake], { account: singleAddr }));
    for (const addr of fiveAddrs) {
      txHashes.push(await vault.write.stake([fiveShare], { account: addr }));
    }
    for (const addr of twentyAddrs) {
      txHashes.push(await vault.write.stake([twentyShare], { account: addr }));
    }
    await testClient.setNextBlockTimestamp({ timestamp: genesisTime + 1_200n });
    await testClient.mine({ blocks: 1 });
    await testClient.setAutomine(true);

    for (const hash of txHashes) {
      const receipt = await publicClient.getTransactionReceipt({ hash });
      expect(receipt.status).to.equal("success");
    }

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);

    const [singleWeight] = await vault.read.holderWeightForEpoch([singleAddr, 1n]);

    let sumFive = 0n;
    for (const addr of fiveAddrs) {
      const [w] = await vault.read.holderWeightForEpoch([addr, 1n]);
      sumFive += w;
    }

    let sumTwenty = 0n;
    for (const addr of twentyAddrs) {
      const [w] = await vault.read.holderWeightForEpoch([addr, 1n]);
      sumTwenty += w;
    }

    expect(sumFive <= singleWeight).to.equal(true);
    expect(sumTwenty <= singleWeight).to.equal(true);
    // Floor truncation loss across N wallets is strictly bounded by N wei
    expect(singleWeight - sumFive <= 5n).to.equal(true);
    expect(singleWeight - sumTwenty <= 20n).to.equal(true);
  });

  it("9. enforces commitStrategy zero-hindsight gate", async function () {
    const { vault, alice, genesisTime } = await deployConfiguredFixture();
    const commitment = keccak256(toBytes("radema-strategy-epoch-1"));

    await expectRevertWithError(
      vault.write.commitStrategy([0n, commitment], { account: alice.account }),
      "InvalidEpochId"
    );
    await expectRevertWithError(
      vault.write.commitStrategy([1n, zeroHash], { account: alice.account }),
      "InvalidCommitment"
    );

    // Valid before epoch 1 starts
    await vault.write.commitStrategy([1n, commitment], { account: alice.account });
    expect(await vault.read.commitments([1n, alice.account.address])).to.equal(commitment);

    // Duplicate commit rejected
    await expectRevertWithError(
      vault.write.commitStrategy([1n, commitment], { account: alice.account }),
      "AlreadyCommitted"
    );

    // Once epoch 1 opens, new commits for epoch 1 revert
    await setNextTimestamp(genesisTime);
    await expectRevertWithError(
      vault.write.commitStrategy([1n, keccak256(toBytes("late-commit"))], {
        account: alice.account,
      }),
      "EpochAlreadyStarted"
    );
  });

  it("10. enforces monotonic clock and 15% EWMR keeper rapid-drain defense", async function () {
    const { vault, owner, keeper, stranger, genesisTime } = await deployConfiguredFixture();

    const reserve = parseEther("100");
    await owner.sendTransaction({ to: vault.address, value: reserve });

    const root1 = keccak256(toBytes("root-1"));
    const cid1 = keccak256(toBytes("cid-1"));

    // Non-keeper blocked
    await expectRevertWithError(
      vault.write.finalizeEpoch([1n, root1, parseEther("10"), cid1], {
        account: stranger.account,
      }),
      "OnlyKeeper"
    );

    // Premature finalization before epoch end blocked
    await setNextTimestamp(genesisTime + EPOCH_DURATION - 1n);
    await expectRevertWithError(
      vault.write.finalizeEpoch([1n, root1, parseEther("10"), cid1], {
        account: keeper.account,
      }),
      "EpochNotEnded"
    );

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);

    // Out-of-order epoch sequence blocked
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, root1, parseEther("10"), cid1], {
        account: keeper.account,
      }),
      "InvalidEpochSequence"
    );

    // 15% cap against 70% arena reserve + 1 wei reverts
    const arenaReserve = (reserve * ARENA_FEE_BPS) / BPS_DENOMINATOR; // 70 HYPE
    const cap1 = (arenaReserve * MAX_EPOCH_BPS) / BPS_DENOMINATOR; // 10.5 HYPE
    expect(await vault.read.availableReserve()).to.equal(arenaReserve);
    expect(await vault.read.maxEpochPayout()).to.equal(cap1);
    await expectRevertWithError(
      vault.write.finalizeEpoch([1n, root1, cap1 + 1n, cid1], {
        account: keeper.account,
      }),
      "ExceedsEpochCap"
    );

    // Exact 15% cap succeeds
    await vault.write.finalizeEpoch([1n, root1, cap1, cid1], { account: keeper.account });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(1n);
    expect(await vault.read.availableReserve()).to.equal(arenaReserve - cap1);

    // Epoch 2 ceiling compounds down to 15% of remaining 59.5 HYPE arena reserve
    const ep1FinalizedAt = await vault.read.lastFinalizedAt();
    await mineAtTimestamp(ep1FinalizedAt + EPOCH_DURATION);
    const cap2 = ((arenaReserve - cap1) * MAX_EPOCH_BPS) / BPS_DENOMINATOR;
    expect(await vault.read.maxEpochPayout()).to.equal(cap2);
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, keccak256(toBytes("root-2")), cap2 + 1n, cid1], {
        account: keeper.account,
      }),
      "ExceedsEpochCap"
    );
  });

  it("11. supports empty epoch advancement and 3-epoch downtime sequential catch-up (2 -> 3 -> 4)", async function () {
    const { vault, owner, keeper, genesisTime } = await deployConfiguredFixture();
    await owner.sendTransaction({ to: vault.address, value: parseEther("30") });

    const root1 = keccak256(toBytes("epoch-1-root"));
    const cid = keccak256(toBytes("snapshot-cid"));

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);
    await vault.write.finalizeEpoch([1n, root1, parseEther("3"), cid], {
      account: keeper.account,
    });

    // Advance through 3 full epochs of keeper downtime (Epochs 2, 3, 4 ended)
    await mineAtTimestamp(genesisTime + EPOCH_DURATION * 4n);

    // Mismatched payout/root configs revert
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, root1, 0n, cid], { account: keeper.account }),
      "InvalidEpochPayoutConfig"
    );
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, zeroHash, parseEther("1"), cid], {
        account: keeper.account,
      }),
      "InvalidEpochPayoutConfig"
    );

    // Jumping directly to epoch 4 fails
    await expectRevertWithError(
      vault.write.finalizeEpoch([4n, keccak256(toBytes("epoch-4-root")), parseEther("2"), cid], {
        account: keeper.account,
      }),
      "InvalidEpochSequence"
    );

    // Sequential catch-up: empty 2 -> empty 3 -> active 4
    await vault.write.finalizeEpoch([2n, zeroHash, 0n, cid], { account: keeper.account });
    await vault.write.finalizeEpoch([3n, zeroHash, 0n, cid], { account: keeper.account });
    await vault.write.finalizeEpoch(
      [4n, keccak256(toBytes("epoch-4-root")), parseEther("2"), cid],
      { account: keeper.account }
    );

    expect(await vault.read.lastFinalizedEpoch()).to.equal(4n);
    const ep2 = await vault.read.epochs([2n]);
    expect(ep2[0]).to.equal(zeroHash);
    expect(ep2[2]).to.equal(0n);
  });

  it("12. pays single claimEpochReward and batch claimEpochRewards using @openzeppelin/merkle-tree StandardMerkleTree", async function () {
    const { vault, owner, keeper, alice, bob, genesisTime, publicClient } =
      await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });

    const aliceEp1 = parseEther("3");
    const bobEp1 = parseEther("2");
    const tree1 = StandardMerkleTree.of(
      [
        [1n.toString(), alice.account.address, aliceEp1.toString()],
        [1n.toString(), bob.account.address, bobEp1.toString()],
      ],
      ["uint256", "address", "uint256"]
    );

    const aliceEp2 = parseEther("1");
    const bobEp2 = parseEther("4");
    const tree2 = StandardMerkleTree.of(
      [
        [2n.toString(), alice.account.address, aliceEp2.toString()],
        [2n.toString(), bob.account.address, bobEp2.toString()],
      ],
      ["uint256", "address", "uint256"]
    );

    const cid = keccak256(toBytes("ipfs-cid"));
    await setNextTimestamp(genesisTime + EPOCH_DURATION);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, aliceEp1 + bobEp1, cid], {
      account: keeper.account,
    });
    const tEp2Finalize = genesisTime + EPOCH_DURATION * 2n;
    await setNextTimestamp(tEp2Finalize);
    await vault.write.finalizeEpoch([2n, tree2.root as Hex, aliceEp2 + bobEp2, cid], {
      account: keeper.account,
    });

    // Advance past 1-hour optimistic challenge window for both epochs
    await mineAtTimestamp(tEp2Finalize + OPTIMISTIC_CLAIM_DELAY);

    // Alice single claim for Epoch 1
    const aliceProof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      aliceEp1.toString(),
    ]) as Hex[];
    const aliceBalBefore = await publicClient.getBalance({ address: alice.account.address });
    const tx1 = await vault.write.claimEpochReward([1n, aliceEp1, aliceProof1], {
      account: alice.account,
    });
    const receipt1 = await publicClient.waitForTransactionReceipt({ hash: tx1 });
    const gasCost1 = receipt1.gasUsed * receipt1.effectiveGasPrice;
    const aliceBalAfter = await publicClient.getBalance({ address: alice.account.address });

    expect(aliceBalAfter - aliceBalBefore + gasCost1).to.equal(aliceEp1);
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);

    // Bob batch claim for Epoch 1 + Epoch 2
    const bobProof1 = tree1.getProof([
      1n.toString(),
      bob.account.address,
      bobEp1.toString(),
    ]) as Hex[];
    const bobProof2 = tree2.getProof([
      2n.toString(),
      bob.account.address,
      bobEp2.toString(),
    ]) as Hex[];

    const bobBalBefore = await publicClient.getBalance({ address: bob.account.address });
    const tx2 = await vault.write.claimEpochRewards(
      [
        [1n, 2n],
        [bobEp1, bobEp2],
        [bobProof1, bobProof2],
      ],
      { account: bob.account }
    );
    const receipt2 = await publicClient.waitForTransactionReceipt({ hash: tx2 });
    const gasCost2 = receipt2.gasUsed * receipt2.effectiveGasPrice;
    const bobBalAfter = await publicClient.getBalance({ address: bob.account.address });

    expect(bobBalAfter - bobBalBefore + gasCost2).to.equal(bobEp1 + bobEp2);
    expect(await vault.read.claimed([1n, bob.account.address])).to.equal(true);
    expect(await vault.read.claimed([2n, bob.account.address])).to.equal(true);
    expect(await vault.read.totalUnclaimedAllocated()).to.equal(aliceEp2);
  });

  it("13. enforces per-epoch cap isolation so an over-allocated epoch 2 leaf cannot raid epoch 1 unclaimed funds", async function () {
    const { vault, owner, keeper, alice, bob, genesisTime } = await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });
    const cid = keccak256(toBytes("cid"));

    // Epoch 1 allocates 10 HYPE to Alice (kept unclaimed)
    const ep1Amount = parseEther("10");
    const tree1 = StandardMerkleTree.of(
      [[1n.toString(), alice.account.address, ep1Amount.toString()]],
      ["uint256", "address", "uint256"]
    );

    // Epoch 2 allocates 1 HYPE totalPayout, but rogue keeper embeds a 5 HYPE leaf for Bob
    const rogueAmount = parseEther("5");
    const tree2 = StandardMerkleTree.of(
      [[2n.toString(), bob.account.address, rogueAmount.toString()]],
      ["uint256", "address", "uint256"]
    );

    await setNextTimestamp(genesisTime + EPOCH_DURATION);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, ep1Amount, cid], {
      account: keeper.account,
    });
    const tEp2Finalize = genesisTime + EPOCH_DURATION * 2n;
    await setNextTimestamp(tEp2Finalize);
    await vault.write.finalizeEpoch([2n, tree2.root as Hex, parseEther("1"), cid], {
      account: keeper.account,
    });

    await mineAtTimestamp(tEp2Finalize + OPTIMISTIC_CLAIM_DELAY);

    const rogueProof = tree2.getProof([
      2n.toString(),
      bob.account.address,
      rogueAmount.toString(),
    ]) as Hex[];

    await expectRevertWithError(
      vault.write.claimEpochReward([2n, rogueAmount, rogueProof], { account: bob.account }),
      "EpochAllocationExceeded"
    );

    // Epoch 1 funds remain completely intact and claimable by Alice
    const aliceProof = tree1.getProof([
      1n.toString(),
      alice.account.address,
      ep1Amount.toString(),
    ]) as Hex[];
    await vault.write.claimEpochReward([1n, ep1Amount, aliceProof], { account: alice.account });
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);
  });

  it("14. blocks Merkle forgery, wrong sender, cross-epoch replay, double claim, and ReentrantClaimer reentrancy", async function () {
    const { vault, owner, keeper, alice, bob, genesisTime, publicClient } =
      await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("40") });
    const attacker = await hre.viem.deployContract("ReentrantClaimer");

    const aliceAmount = parseEther("2");
    const attackerAmount = parseEther("2");
    const tree1 = StandardMerkleTree.of(
      [
        [1n.toString(), alice.account.address, aliceAmount.toString()],
        [1n.toString(), attacker.address, attackerAmount.toString()],
      ],
      ["uint256", "address", "uint256"]
    );
    const tree2 = StandardMerkleTree.of(
      [[2n.toString(), bob.account.address, parseEther("1").toString()]],
      ["uint256", "address", "uint256"]
    );

    const cid = keccak256(toBytes("cid"));
    await setNextTimestamp(genesisTime + EPOCH_DURATION);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, aliceAmount + attackerAmount, cid], {
      account: keeper.account,
    });
    const tEp2Finalize = genesisTime + EPOCH_DURATION * 2n;
    await setNextTimestamp(tEp2Finalize);
    await vault.write.finalizeEpoch([2n, tree2.root as Hex, parseEther("1"), cid], {
      account: keeper.account,
    });

    await mineAtTimestamp(tEp2Finalize + OPTIMISTIC_CLAIM_DELAY);

    const aliceProof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      aliceAmount.toString(),
    ]) as Hex[];
    const attackerProof1 = tree1.getProof([
      1n.toString(),
      attacker.address,
      attackerAmount.toString(),
    ]) as Hex[];

    // Forged amount
    await expectRevertWithError(
      vault.write.claimEpochReward([1n, aliceAmount + 1n, aliceProof1], {
        account: alice.account,
      }),
      "InvalidMerkleProof"
    );

    // Wrong sender using Alice's proof
    await expectRevertWithError(
      vault.write.claimEpochReward([1n, aliceAmount, aliceProof1], {
        account: bob.account,
      }),
      "InvalidMerkleProof"
    );

    // Cross-epoch replay (Epoch 1 proof against Epoch 2)
    await expectRevertWithError(
      vault.write.claimEpochReward([2n, aliceAmount, aliceProof1], {
        account: alice.account,
      }),
      "InvalidMerkleProof"
    );

    // Valid claim followed by double claim
    await vault.write.claimEpochReward([1n, aliceAmount, aliceProof1], {
      account: alice.account,
    });
    await expectRevertWithError(
      vault.write.claimEpochReward([1n, aliceAmount, aliceProof1], {
        account: alice.account,
      }),
      "AlreadyClaimed"
    );

    // ReentrantClaimer reentrancy attack reverts cleanly
    await expectRevertWithError(
      attacker.write.attack([vault.address, 1n, attackerAmount, attackerProof1]),
      "NativeTransferFailed"
    );
    expect(await publicClient.getBalance({ address: attacker.address })).to.equal(0n);
    expect(await vault.read.claimed([1n, attacker.address])).to.equal(false);
  });

  it("15. enforces 24-hour keeper timelock and verifies zero sweep/drain/admin-escape functions in ABI", async function () {
    const { vault, owner, alice, stranger } = await deployConfiguredFixture();

    await expectRevertWithError(
      vault.write.proposeKeeper([alice.account.address], { account: stranger.account }),
      "OwnableUnauthorizedAccount"
    );
    await expectRevertWithError(
      vault.write.proposeKeeper([zeroAddress], { account: owner.account }),
      "InvalidKeeper"
    );

    // Propose new keeper and test cancel flow
    await vault.write.proposeKeeper([alice.account.address], { account: owner.account });
    const effectiveAt1 = await vault.read.keeperEffectiveAt();
    expect(getAddress(await vault.read.pendingKeeper())).to.equal(
      getAddress(alice.account.address)
    );

    // 1 second before timelock expires must revert
    await setNextTimestamp(effectiveAt1 - 1n);
    await expectRevertWithError(
      vault.write.executeKeeper({ account: stranger.account }),
      "TimelockNotElapsed"
    );

    // Owner cancels proposal
    await vault.write.cancelKeeperProposal({ account: owner.account });
    expect(await vault.read.pendingKeeper()).to.equal(zeroAddress);
    await expectRevertWithError(
      vault.write.executeKeeper({ account: stranger.account }),
      "NoPendingKeeper"
    );

    // Re-propose and execute permissionlessly once 24h elapses
    const proposeTime = (await getLatestTimestamp()) + 10n;
    await setNextTimestamp(proposeTime);
    await vault.write.proposeKeeper([alice.account.address], { account: owner.account });
    const effectiveAt2 = await vault.read.keeperEffectiveAt();
    expect(effectiveAt2).to.equal(proposeTime + KEEPER_TIMELOCK);

    await setNextTimestamp(effectiveAt2);
    await vault.write.executeKeeper({ account: stranger.account });
    expect(getAddress(await vault.read.keeper())).to.equal(getAddress(alice.account.address));
    expect(await vault.read.pendingKeeper()).to.equal(zeroAddress);

    // ABI reflection: zero forbidden admin escape hatches
    const artifact = await hre.artifacts.readArtifact("RademaVault");
    const forbiddenPattern = /sweep|withdraw|drain|rescue|emergency|pause|upgrade|mint|burn/i;
    const functionNames: string[] = [];
    for (const entry of artifact.abi) {
      if (entry.type === "function") {
        functionNames.push(entry.name);
      }
    }

    expect(functionNames.length).to.be.greaterThan(0);
    const forbiddenMatches = functionNames.filter((name) => forbiddenPattern.test(name));
    expect(forbiddenMatches).to.deep.equal([]);
  });

  it("16. kills 1-wei partial-unstake bypass (zero dwell inflation vs full unstake)", async function () {
    const { vault, rdma, alice, bob, genesisTime } = await deployConfiguredFixture();
    const testClient = await hre.viem.getTestClient();
    const publicClient = await hre.viem.getPublicClient();

    const stakeAmount = parseEther("10000");
    await rdma.write.mint([alice.account.address, stakeAmount]);
    await rdma.write.mint([bob.account.address, stakeAmount]);
    await rdma.write.approve([vault.address, stakeAmount], { account: alice.account });
    await rdma.write.approve([vault.address, stakeAmount], { account: bob.account });

    // Both Alice and Bob stake 10,000 RDMA at exact same timestamp (genesisTime)
    await testClient.setAutomine(false);
    const txA1 = await vault.write.stake([stakeAmount], { account: alice.account });
    const txB1 = await vault.write.stake([stakeAmount], { account: bob.account });
    await testClient.setNextBlockTimestamp({ timestamp: genesisTime });
    await testClient.mine({ blocks: 1 });
    await testClient.setAutomine(true);
    expect((await publicClient.getTransactionReceipt({ hash: txA1 })).status).to.equal("success");
    expect((await publicClient.getTransactionReceipt({ hash: txB1 })).status).to.equal("success");

    // 10s later: Alice fully unstakes; Bob unstakes (amount - 1 wei) trying to farm epoch-end dwell
    await testClient.setAutomine(false);
    const txA2 = await vault.write.unstake([stakeAmount], { account: alice.account });
    const txB2 = await vault.write.unstake([stakeAmount - 1n], { account: bob.account });
    await testClient.setNextBlockTimestamp({ timestamp: genesisTime + 10n });
    await testClient.mine({ blocks: 1 });
    await testClient.setAutomine(true);
    expect((await publicClient.getTransactionReceipt({ hash: txA2 })).status).to.equal("success");
    expect((await publicClient.getTransactionReceipt({ hash: txB2 })).status).to.equal("success");

    await mineAtTimestamp(genesisTime + EPOCH_DURATION);

    const [aliceWeight, aliceTwab, aliceMaturityBps] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      1n,
    ]);
    const [bobWeight, bobTwab, bobMaturityBps] = await vault.read.holderWeightForEpoch([
      bob.account.address,
      1n,
    ]);

    expect(bobTwab - aliceTwab <= 1n).to.equal(true);
    expect(bobWeight - aliceWeight <= 1n).to.equal(true);
    expect(bobMaturityBps).to.equal(aliceMaturityBps);
  });

  it("17. preserves epoch-boundary tEnd immunity and protects same-epoch mature dwell from tiny re-stake", async function () {
    const { vault, rdma, alice, bob, genesisTime } = await deployConfiguredFixture();

    const matureEpochId = 10n; // well past 4h DWELL_MATURITY
    const tStart = await vault.read.epochStartTime([matureEpochId]);
    const tEnd = await vault.read.epochEndTime([matureEpochId]);

    const aliceBase = parseEther("1000");
    const aliceTopUp = parseEther("99000");
    const bobBase = parseEther("10000");
    const bobTinyRestake = parseEther("1");

    await rdma.write.mint([alice.account.address, aliceBase + aliceTopUp]);
    await rdma.write.approve([vault.address, aliceBase + aliceTopUp], { account: alice.account });
    await rdma.write.mint([bob.account.address, bobBase + bobTinyRestake]);
    await rdma.write.approve([vault.address, bobBase + bobTinyRestake], { account: bob.account });

    // Both Alice and Bob stake at genesisTime so both are 100% mature before Epoch 10 starts
    await setNextTimestamp(genesisTime);
    await vault.write.stake([aliceBase], { account: alice.account });
    await vault.write.stake([bobBase], { account: bob.account });

    // Part B: Bob holds 10k mature RDMA for half of Epoch 10, fully exits, then re-stakes 1 RDMA inside Epoch 10
    await setNextTimestamp(tStart + EPOCH_DURATION / 2n);
    await vault.write.unstake([bobBase], { account: bob.account });
    await setNextTimestamp(tStart + EPOCH_DURATION / 2n + 100n);
    await vault.write.stake([bobTinyRestake], { account: bob.account });

    // Part A: Alice stakes 99k RDMA at EXACT tEnd (opening second of Epoch 11)
    await setNextTimestamp(tEnd);
    await vault.write.stake([aliceTopUp], { account: alice.account });

    const [aliceWeight, aliceTwab, aliceMaturity] = await vault.read.holderWeightForEpoch([
      alice.account.address,
      matureEpochId,
    ]);
    // Zero single-wei dilution on completed Epoch 10
    expect(aliceTwab).to.equal(aliceBase);
    expect(aliceWeight).to.equal(aliceBase);
    expect(aliceMaturity).to.equal(BPS_DENOMINATOR);

    const [bobWeight, bobTwab] = await vault.read.holderWeightForEpoch([
      bob.account.address,
      matureEpochId,
    ]);
    // Bob keeps 100% of his 5,000 RDMA mature weight from the first half of Epoch 10
    expect(bobTwab >= bobBase / 2n).to.equal(true);
    expect(bobWeight >= bobBase / 2n).to.equal(true);
  });

  it("18. allows 1-block owner revokeKeeper() while keeping user actions live and enforcing 24h timelock to install new keeper", async function () {
    const { vault, rdma, splitter, owner, keeper, alice, stranger, genesisTime } =
      await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("20") });
    await rdma.write.mint([alice.account.address, parseEther("100")]);
    await rdma.write.approve([vault.address, parseEther("100")], { account: alice.account });

    // Finalize Epoch 1 before compromise so Alice has a live claimable reward
    const aliceReward = parseEther("1");
    const tree1 = StandardMerkleTree.of(
      [[1n.toString(), alice.account.address, aliceReward.toString()]],
      ["uint256", "address", "uint256"]
    );
    const cid = keccak256(toBytes("ep1-cid"));
    await setNextTimestamp(genesisTime + EPOCH_DURATION);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, aliceReward, cid], {
      account: keeper.account,
    });

    // Non-owner cannot revoke keeper
    await expectRevertWithError(
      vault.write.revokeKeeper({ account: stranger.account }),
      "OwnableUnauthorizedAccount"
    );

    // Owner immediately revokes compromised keeper in 1 block
    await vault.write.revokeKeeper({ account: owner.account });
    expect(await vault.read.keeper()).to.equal(zeroAddress);

    // Revoking again when already revoked reverts
    await expectRevertWithError(
      vault.write.revokeKeeper({ account: owner.account }),
      "InvalidKeeper"
    );

    // Compromised keeper is immediately blocked from finalizing Epoch 2
    // Advance past both Epoch 2 end and Epoch 1's 1-hour optimistic challenge window
    await mineAtTimestamp(genesisTime + EPOCH_DURATION + OPTIMISTIC_CLAIM_DELAY);
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, keccak256(toBytes("rogue-root")), parseEther("1"), cid], {
        account: keeper.account,
      }),
      "OnlyKeeper"
    );

    // User staking, unstaking, claims, strategy commitments, and fee pulls remain 100% live!
    await vault.write.stake([parseEther("50")], { account: alice.account });
    await vault.write.unstake([parseEther("25")], { account: alice.account });
    await vault.write.commitStrategy([5n, keccak256(toBytes("strat-5"))], {
      account: alice.account,
    });
    const proof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      aliceReward.toString(),
    ]) as Hex[];
    await vault.write.claimEpochReward([1n, aliceReward, proof1], { account: alice.account });
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);

    await owner.sendTransaction({ to: splitter.address, value: parseEther("1") });
    await splitter.write.setOwed([vault.address, parseEther("1")]);
    await vault.write.pullMontraFees({ account: stranger.account });

    // Installing replacement keeper still requires 24h timelock
    const proposeTs = (await getLatestTimestamp()) + 10n;
    await setNextTimestamp(proposeTs);
    await vault.write.proposeKeeper([alice.account.address], { account: owner.account });
    const effectiveAt = await vault.read.keeperEffectiveAt();
    expect(effectiveAt).to.equal(proposeTs + KEEPER_TIMELOCK);

    await setNextTimestamp(effectiveAt - 1n);
    await expectRevertWithError(
      vault.write.executeKeeper({ account: stranger.account }),
      "TimelockNotElapsed"
    );

    await setNextTimestamp(effectiveAt);
    await vault.write.executeKeeper({ account: stranger.account });
    expect(getAddress(await vault.read.keeper())).to.equal(getAddress(alice.account.address));

    // New keeper can finalize Epoch 2 cleanly
    await vault.write.finalizeEpoch([2n, zeroHash, 0n, zeroHash], { account: alice.account });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(2n);
  });

  it("19. enforces half-epoch PayoutCooldownActive (2x backlog drain) while allowing immediate zero-payout catch-up epochs", async function () {
    const { vault, owner, keeper, genesisTime } = await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });
    const cid = keccak256(toBytes("backlog-cid"));
    const payoutCooldown = EPOCH_DURATION / 2n;

    // Fast-forward past 5 ended epochs
    const t5 = genesisTime + EPOCH_DURATION * 5n;
    await setNextTimestamp(t5);

    // Epoch 1 non-zero payout succeeds and arms half-epoch cooldown
    await vault.write.finalizeEpoch([1n, keccak256(toBytes("r1")), parseEther("10"), cid], {
      account: keeper.account,
    });
    expect(await vault.read.lastFinalizedAt()).to.equal(t5);

    // Immediate non-zero Epoch 2 reverts with PayoutCooldownActive
    await expectRevertWithError(
      vault.write.finalizeEpoch([2n, keccak256(toBytes("r2")), parseEther("1"), cid], {
        account: keeper.account,
      }),
      "PayoutCooldownActive"
    );

    // Zero-payout catch-up epochs (2 and 3) succeed immediately without waiting
    await vault.write.finalizeEpoch([2n, zeroHash, 0n, zeroHash], { account: keeper.account });
    await vault.write.finalizeEpoch([3n, zeroHash, 0n, zeroHash], { account: keeper.account });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(3n);
    expect(await vault.read.lastFinalizedAt()).to.equal(t5);

    // 1 second before half-epoch cooldown expires still reverts
    await setNextTimestamp(t5 + payoutCooldown - 1n);
    await expectRevertWithError(
      vault.write.finalizeEpoch([4n, keccak256(toBytes("r4")), parseEther("5"), cid], {
        account: keeper.account,
      }),
      "PayoutCooldownActive"
    );

    // Once epochDuration / 2 elapses, next non-zero payout succeeds
    await setNextTimestamp(t5 + payoutCooldown);
    await vault.write.finalizeEpoch([4n, keccak256(toBytes("r4")), parseEther("5"), cid], {
      account: keeper.account,
    });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(4n);
    expect(await vault.read.lastFinalizedAt()).to.equal(t5 + payoutCooldown);

    // Another epochDuration / 2 later, Epoch 5 succeeds — backlog drains cleanly at 2x speed
    await setNextTimestamp(t5 + EPOCH_DURATION);
    await vault.write.finalizeEpoch([5n, keccak256(toBytes("r5")), parseEther("4"), cid], {
      account: keeper.account,
    });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(5n);
    expect(await vault.read.lastFinalizedAt()).to.equal(t5 + EPOCH_DURATION);
  });

  it("20. rejects zero-share or mismatched FeeSplitter on configureMontra and rejects zero snapshotCid on non-empty epoch payout", async function () {
    const [owner, keeper] = await hre.viem.getWalletClients();
    const now = await getLatestTimestamp();
    const genesisTime = now + 1_000n;

    const vault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      genesisTime,
      EPOCH_DURATION,
    ]);
    const rdma = await hre.viem.deployContract("MockERC20", ["RADEMA", "RDMA"]);

    // Zero share for vault rejected
    const zeroShareSplitter = await hre.viem.deployContract("MockFeeSplitter", [
      rdma.address,
      zeroAddress,
      [owner.account.address, vault.address],
    ]);
    await zeroShareSplitter.write.setShares([[10_000n, 0n]]);
    await expectRevertWithError(
      vault.write.configureMontra([zeroShareSplitter.address], { account: owner.account }),
      "InvalidFeeSplitter"
    );

    // Length mismatch between recipients and shares rejected
    await zeroShareSplitter.write.setShares([[10_000n]]);
    await expectRevertWithError(
      vault.write.configureMontra([zeroShareSplitter.address], { account: owner.account }),
      "InvalidFeeSplitter"
    );

    // Positive share succeeds
    await zeroShareSplitter.write.setShares([[3_000n, 7_000n]]);
    await vault.write.configureMontra([zeroShareSplitter.address], { account: owner.account });

    // Non-empty epoch payout with snapshotCid == bytes32(0) reverts
    await owner.sendTransaction({ to: vault.address, value: parseEther("20") });
    await mineAtTimestamp(genesisTime + EPOCH_DURATION);
    await expectRevertWithError(
      vault.write.finalizeEpoch([1n, keccak256(toBytes("r1")), parseEther("1"), zeroHash], {
        account: keeper.account,
      }),
      "InvalidEpochPayoutConfig"
    );

    // Zero-payout epoch with snapshotCid == bytes32(0) is allowed
    await vault.write.finalizeEpoch([1n, zeroHash, 0n, zeroHash], { account: keeper.account });
    expect(await vault.read.lastFinalizedEpoch()).to.equal(1n);
  });

  it("21. enforces exact 3-bucket HYPE solvency partition and 30/70 automatic split across all lifecycle mutations", async function () {
    const { vault, rdma, splitter, owner, keeper, alice, stranger, genesisTime, publicClient } =
      await deployConfiguredFixture();

    const assertSolvency = async () => {
      const [arena, passive, unclaimed, bal] = await Promise.all([
        vault.read.accountedArenaReserve(),
        vault.read.passivePoolReserved(),
        vault.read.totalUnclaimedAllocated(),
        publicClient.getBalance({ address: vault.address }),
      ]);
      expect(arena + passive + unclaimed).to.equal(bal);
      return { arena, passive, unclaimed, bal };
    };

    await rdma.write.mint([alice.account.address, parseEther("1000")]);
    await rdma.write.approve([vault.address, parseEther("1000")], { account: alice.account });

    // Stake first so passive stream activates immediately on fee pull
    await setNextTimestamp(genesisTime);
    await vault.write.stake([parseEther("1000")], { account: alice.account });
    await assertSolvency();

    // 1. Pull 100 HYPE from Montra FeeSplitter -> exact 70 arena / 30 passive
    const pull1 = parseEther("100");
    await owner.sendTransaction({ to: splitter.address, value: pull1 });
    await splitter.write.setOwed([vault.address, pull1]);
    await vault.write.pullMontraFees({ account: stranger.account });

    const s1 = await assertSolvency();
    expect(s1.arena).to.equal(parseEther("70"));
    expect(s1.passive).to.equal(parseEther("30"));
    expect(s1.unclaimed).to.equal(0n);
    expect(await vault.read.availableReserve()).to.equal(parseEther("70"));

    // 2. Direct HYPE transfer (odd wei amount = 10_000_000_000_000_000_003 wei) previews exact 70% in availableReserve()
    const directSend = 10_000_000_000_000_000_003n;
    await owner.sendTransaction({ to: vault.address, value: directSend });
    const expectedDirectPassive = (directSend * PASSIVE_FEE_BPS) / BPS_DENOMINATOR;
    const expectedDirectArena = directSend - expectedDirectPassive;
    expect(await vault.read.availableReserve()).to.equal(parseEther("70") + expectedDirectArena);

    // 3. finalizeEpoch syncs unsynced transfer, deducts payout from accountedArenaReserve -> totalUnclaimedAllocated
    const ep1Payout = parseEther("5");
    const tree1 = StandardMerkleTree.of(
      [[1n.toString(), alice.account.address, ep1Payout.toString()]],
      ["uint256", "address", "uint256"]
    );
    const tEp1 = genesisTime + EPOCH_DURATION;
    await setNextTimestamp(tEp1);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, ep1Payout, keccak256(toBytes("c1"))], {
      account: keeper.account,
    });
    const s2 = await assertSolvency();
    expect(s2.arena).to.equal(parseEther("70") + expectedDirectArena - ep1Payout);
    expect(s2.passive).to.equal(parseEther("30") + expectedDirectPassive);
    expect(s2.unclaimed).to.equal(ep1Payout);

    // 4. Advance past both challenge window & full 6h stream, claim both passive yield and epoch reward
    await mineAtTimestamp(tEp1 + STREAM_DURATION);
    await vault.write.claimPassiveYield({ account: alice.account });
    await assertSolvency();

    const proof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      ep1Payout.toString(),
    ]) as Hex[];
    await vault.write.claimEpochReward([1n, ep1Payout, proof1], { account: alice.account });
    const s3 = await assertSolvency();
    expect(s3.unclaimed).to.equal(0n);

    // 5. Unstake preserves exact 3-bucket solvency
    await vault.write.unstake([parseEther("1000")], { account: alice.account });
    await assertSolvency();
  });

  it("22. parks passive HYPE cleanly when totalStaked == 0 and pauses/resumes mid-stream with zero lost HYPE", async function () {
    const { vault, rdma, splitter, owner, alice, bob, stranger, genesisTime, publicClient } =
      await deployConfiguredFixture();

    await rdma.write.mint([alice.account.address, parseEther("1000")]);
    await rdma.write.approve([vault.address, parseEther("1000")], { account: alice.account });
    await rdma.write.mint([bob.account.address, parseEther("500")]);
    await rdma.write.approve([vault.address, parseEther("500")], { account: bob.account });

    // Part A: 10 HYPE arrives when totalStaked == 0 -> 3 HYPE parks in pendingPassiveNoStakers
    const feeAmount = parseEther("10");
    await owner.sendTransaction({ to: splitter.address, value: feeAmount });
    await splitter.write.setOwed([vault.address, feeAmount]);
    await setNextTimestamp(genesisTime);
    await vault.write.pullMontraFees({ account: stranger.account });

    expect(await vault.read.totalStaked()).to.equal(0n);
    expect(await vault.read.passivePoolReserved()).to.equal(parseEther("3"));
    expect(await vault.read.pendingPassiveNoStakers()).to.equal(parseEther("3"));
    expect(await vault.read.rewardRateScaled()).to.equal(0n);

    // Wait 12 hours with zero stakers — ZERO HYPE lost!
    const tAliceStake = genesisTime + 43_200n;
    await setNextTimestamp(tAliceStake);
    await vault.write.stake([parseEther("1000")], { account: alice.account });

    // Auto-flushed into a fresh 6-hour stream
    expect(await vault.read.pendingPassiveNoStakers()).to.equal(0n);
    expect(await vault.read.streamPeriodFinish()).to.equal(tAliceStake + STREAM_DURATION);
    expect((await vault.read.rewardRateScaled()) > 0n).to.equal(true);

    // Part B: Alice exits 100% exactly halfway through the 6h stream (after 3h -> 1.5 HYPE earned, 1.5 HYPE unstreamed)
    const tAliceExit = tAliceStake + STREAM_DURATION / 2n;
    await setNextTimestamp(tAliceExit);
    await vault.write.unstake([parseEther("1000")], { account: alice.account });

    expect(await vault.read.totalStaked()).to.equal(0n);
    expect(await vault.read.rewardRateScaled()).to.equal(0n);
    expect(await vault.read.streamPeriodFinish()).to.equal(tAliceExit);

    const aliceAccrued = await vault.read.earnedPassive([alice.account.address]);
    const parkedMidStream = await vault.read.pendingPassiveNoStakers();
    // Exact floor-division dust is bounded by totalStaked / 1e18 (~1,000 wei = 1e-15 HYPE)
    expect(
      aliceAccrued >= parseEther("1.5") - 2_000n && aliceAccrued <= parseEther("1.5")
    ).to.equal(true);
    expect(
      parkedMidStream >= parseEther("1.5") - 2_000n && parkedMidStream <= parseEther("1.5")
    ).to.equal(true);

    // Wait 2 hours with zero stakers, then Bob stakes -> resumes fresh 6-hour stream for remaining 1.5 HYPE
    const tBobStake = tAliceExit + 7_200n;
    await setNextTimestamp(tBobStake);
    await vault.write.stake([parseEther("500")], { account: bob.account });

    expect(await vault.read.pendingPassiveNoStakers()).to.equal(0n);
    expect(await vault.read.streamPeriodFinish()).to.equal(tBobStake + STREAM_DURATION);

    // Advance past Bob's 6h stream and verify both Alice and Bob claim their exact shares
    await mineAtTimestamp(tBobStake + STREAM_DURATION);

    const aliceBefore = await publicClient.getBalance({ address: alice.account.address });
    const txA = await vault.write.claimPassiveYield({ account: alice.account });
    const rA = await publicClient.waitForTransactionReceipt({ hash: txA });
    const aliceNet =
      (await publicClient.getBalance({ address: alice.account.address })) -
      aliceBefore +
      rA.gasUsed * rA.effectiveGasPrice;

    const bobBefore = await publicClient.getBalance({ address: bob.account.address });
    const txB = await vault.write.claimPassiveYield({ account: bob.account });
    const rB = await publicClient.waitForTransactionReceipt({ hash: txB });
    const bobNet =
      (await publicClient.getBalance({ address: bob.account.address })) -
      bobBefore +
      rB.gasUsed * rB.effectiveGasPrice;

    expect(aliceNet >= parseEther("1.5") - 2_000n && aliceNet <= parseEther("1.5")).to.equal(true);
    expect(bobNet >= parseEther("1.5") - 2_000n && bobNet <= parseEther("1.5")).to.equal(true);
    // Total claimed across Alice + Bob equals 3 HYPE within tiny floor-division wei dust (< 4,000 wei = 4e-15 HYPE)
    expect(parseEther("3") - (aliceNet + bobNet) <= 4_000n).to.equal(true);

    // Exact 3-bucket solvency holds
    const [arena, passive, unclaimed, bal] = await Promise.all([
      vault.read.accountedArenaReserve(),
      vault.read.passivePoolReserved(),
      vault.read.totalUnclaimedAllocated(),
      publicClient.getBalance({ address: vault.address }),
    ]);
    expect(arena + passive + unclaimed).to.equal(bal);
  });

  it("23. streams proportional O(1) passive HYPE across multiple stakers, blends mid-stream fees, and defeats 1-second flash-stakers (<0.01%)", async function () {
    const { vault, rdma, owner, alice, bob, carol, genesisTime, publicClient } =
      await deployConfiguredFixture();
    const testClient = await hre.viem.getTestClient();

    const aliceStake = parseEther("3000"); // 75%
    const bobStake = parseEther("1000"); // 25%
    const carolFlash = parseEther("1000000"); // 1M RDMA flash-staker!

    await rdma.write.mint([alice.account.address, aliceStake]);
    await rdma.write.approve([vault.address, aliceStake], { account: alice.account });
    await rdma.write.mint([bob.account.address, bobStake]);
    await rdma.write.approve([vault.address, bobStake], { account: bob.account });
    await rdma.write.mint([carol.account.address, carolFlash]);
    await rdma.write.approve([vault.address, carolFlash], { account: carol.account });

    // Alice & Bob stake in same block at genesisTime
    await testClient.setAutomine(false);
    const txA = await vault.write.stake([aliceStake], { account: alice.account });
    const txB = await vault.write.stake([bobStake], { account: bob.account });
    await testClient.setNextBlockTimestamp({ timestamp: genesisTime });
    await testClient.mine({ blocks: 1 });
    await testClient.setAutomine(true);
    expect((await publicClient.getTransactionReceipt({ hash: txA })).status).to.equal("success");
    expect((await publicClient.getTransactionReceipt({ hash: txB })).status).to.equal("success");

    // 100 HYPE arrives -> 30 HYPE streams over 6h
    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });
    await setNextTimestamp(genesisTime + 10n);
    await vault.write.pullMontraFees({ account: alice.account });

    // 1 hour into stream, Carol flash-stakes 1,000,000 RDMA for 1 second then exits
    const tFlashIn = genesisTime + 3_610n;
    await setNextTimestamp(tFlashIn);
    await vault.write.stake([carolFlash], { account: carol.account });
    await setNextTimestamp(tFlashIn + 1n);
    await vault.write.unstake([carolFlash], { account: carol.account });

    const carolEarned = await vault.read.earnedPassive([carol.account.address]);
    // 1s out of 21,600s is ~0.0046% (< 0.01% of 30 HYPE = 0.003 HYPE)
    expect(carolEarned > 0n).to.equal(true);
    expect(carolEarned * 10_000n < parseEther("30")).to.equal(true);

    // Mid-stream top-up at 3h: another 100 HYPE arrives (30 more passive HYPE blended with remaining ~15 HYPE)
    const tTopUp = genesisTime + 10n + STREAM_DURATION / 2n;
    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });
    await setNextTimestamp(tTopUp);
    await vault.write.pullMontraFees({ account: bob.account });
    expect(await vault.read.streamPeriodFinish()).to.equal(tTopUp + STREAM_DURATION);

    // Advance past blended stream completion
    await mineAtTimestamp(tTopUp + STREAM_DURATION);

    const aliceEarned = await vault.read.earnedPassive([alice.account.address]);
    const bobEarned = await vault.read.earnedPassive([bob.account.address]);

    // Total distributed ~60 HYPE (floor-division dust bounded by peak totalStaked / 1e18 ~ 2e-12 HYPE); Alice gets exact 3x Bob
    const totalEarned = aliceEarned + bobEarned + carolEarned;
    expect(totalEarned <= parseEther("60")).to.equal(true);
    expect(parseEther("60") - totalEarned <= 2_000_000n).to.equal(true);
    const ratioDiff =
      aliceEarned > bobEarned * 3n ? aliceEarned - bobEarned * 3n : bobEarned * 3n - aliceEarned;
    expect(ratioDiff <= 10_000n).to.equal(true);

    // Alice claims in 1 tx and cannot double-claim
    const aliceBalBefore = await publicClient.getBalance({ address: alice.account.address });
    const claimTx = await vault.write.claimPassiveYield({ account: alice.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: claimTx });
    const aliceNet =
      (await publicClient.getBalance({ address: alice.account.address })) -
      aliceBalBefore +
      receipt.gasUsed * receipt.effectiveGasPrice;
    expect(aliceNet).to.equal(aliceEarned);

    await expectRevertWithError(
      vault.write.claimPassiveYield({ account: alice.account }),
      "ZeroAmount"
    );
  });

  it("24. enforces 1-hour optimistic challenge window on epoch claims with exact boundary opening", async function () {
    const { vault, owner, keeper, alice, genesisTime } = await deployConfiguredFixture();
    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });

    const payout = parseEther("4");
    const tree1 = StandardMerkleTree.of(
      [[1n.toString(), alice.account.address, payout.toString()]],
      ["uint256", "address", "uint256"]
    );
    const proof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      payout.toString(),
    ]) as Hex[];

    const tFinalize = genesisTime + EPOCH_DURATION;
    await setNextTimestamp(tFinalize);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, payout, keccak256(toBytes("cid-1"))], {
      account: keeper.account,
    });

    const ep1 = await vault.read.epochs([1n]);
    expect(ep1[5]).to.equal(tFinalize + OPTIMISTIC_CLAIM_DELAY); // claimableAt
    expect(ep1[6]).to.equal(false); // vetoed

    // Claiming 1 second before claimableAt reverts with EpochInChallengeWindow
    await setNextTimestamp(tFinalize + OPTIMISTIC_CLAIM_DELAY - 1n);
    await expectRevertWithError(
      vault.write.claimEpochReward([1n, payout, proof1], { account: alice.account }),
      "EpochInChallengeWindow"
    );

    // Claiming at exact claimableAt succeeds
    await setNextTimestamp(tFinalize + OPTIMISTIC_CLAIM_DELAY);
    await vault.write.claimEpochReward([1n, payout, proof1], { account: alice.account });
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);

    // Empty epoch has claimableAt == 0
    await setNextTimestamp(tFinalize + OPTIMISTIC_CLAIM_DELAY + 10n);
    await vault.write.finalizeEpoch([2n, zeroHash, 0n, zeroHash], { account: keeper.account });
    const ep2 = await vault.read.epochs([2n]);
    expect(ep2[5]).to.equal(0n);
    expect(ep2[6]).to.equal(false);
  });

  it("25. enforces non-custodial vetoUnclaimedEpoch: returns 100% to reserve, sends 0 HYPE to owner, revokes keeper, and locks permanently after claimableAt", async function () {
    const { vault, owner, keeper, alice, stranger, genesisTime, publicClient } =
      await deployConfiguredFixture();
    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });

    const ep1Payout = parseEther("5");
    const ep2Payout = parseEther("4");
    const tree1 = StandardMerkleTree.of(
      [[1n.toString(), alice.account.address, ep1Payout.toString()]],
      ["uint256", "address", "uint256"]
    );
    const tree2 = StandardMerkleTree.of(
      [[2n.toString(), alice.account.address, ep2Payout.toString()]],
      ["uint256", "address", "uint256"]
    );

    // Finalize Epoch 1 (t1) and Epoch 2 (t1 + 1800s) — both inside Epoch 1's 1h challenge window at t1 + 1800s
    const t1 = genesisTime + EPOCH_DURATION;
    await setNextTimestamp(t1);
    await vault.write.finalizeEpoch([1n, tree1.root as Hex, ep1Payout, keccak256(toBytes("c1"))], {
      account: keeper.account,
    });

    const t2 = genesisTime + EPOCH_DURATION * 2n;
    await setNextTimestamp(t2);
    await vault.write.finalizeEpoch([2n, tree2.root as Hex, ep2Payout, keccak256(toBytes("c2"))], {
      account: keeper.account,
    });

    // Non-owner cannot veto
    await expectRevertWithError(
      vault.write.vetoUnclaimedEpoch([2n], { account: stranger.account }),
      "OwnableUnauthorizedAccount"
    );
    // Unfinalized / epoch 0 cannot be vetoed
    await expectRevertWithError(
      vault.write.vetoUnclaimedEpoch([0n], { account: owner.account }),
      "EpochNotFinalized"
    );
    await expectRevertWithError(
      vault.write.vetoUnclaimedEpoch([3n], { account: owner.account }),
      "EpochNotFinalized"
    );

    // Owner vetoes rogue Epoch 2 within challenge window
    const arenaBefore = await vault.read.accountedArenaReserve();
    const unclaimedBefore = await vault.read.totalUnclaimedAllocated();
    const ownerBalBefore = await publicClient.getBalance({ address: owner.account.address });
    const vaultBalBefore = await publicClient.getBalance({ address: vault.address });

    const vetoTx = await vault.write.vetoUnclaimedEpoch([2n], { account: owner.account });
    const vetoReceipt = await publicClient.waitForTransactionReceipt({ hash: vetoTx });
    const vetoGas = vetoReceipt.gasUsed * vetoReceipt.effectiveGasPrice;

    // Owner receives 0 HYPE (paid gas only), vault balance unchanged, 100% returned to accountedArenaReserve, keeper revoked!
    expect(await publicClient.getBalance({ address: owner.account.address })).to.equal(
      ownerBalBefore - vetoGas
    );
    expect(await publicClient.getBalance({ address: vault.address })).to.equal(vaultBalBefore);
    expect(await vault.read.accountedArenaReserve()).to.equal(arenaBefore + ep2Payout);
    expect(await vault.read.totalUnclaimedAllocated()).to.equal(unclaimedBefore - ep2Payout);
    expect(await vault.read.keeper()).to.equal(zeroAddress);

    const ep2After = await vault.read.epochs([2n]);
    expect(ep2After[0]).to.equal(zeroHash); // merkleRoot wiped
    expect(ep2After[6]).to.equal(true); // vetoed

    // Duplicate veto reverts
    await expectRevertWithError(
      vault.write.vetoUnclaimedEpoch([2n], { account: owner.account }),
      "EpochVetoed"
    );

    // Claiming vetoed Epoch 2 reverts with EpochVetoed (even after claimableAt!)
    const proof2 = tree2.getProof([
      2n.toString(),
      alice.account.address,
      ep2Payout.toString(),
    ]) as Hex[];
    await setNextTimestamp(t2 + OPTIMISTIC_CLAIM_DELAY);
    await expectRevertWithError(
      vault.write.claimEpochReward([2n, ep2Payout, proof2], { account: alice.account }),
      "EpochVetoed"
    );

    // Trying to veto Epoch 1 AFTER its claimableAt reverts with ChallengeWindowElapsed
    await expectRevertWithError(
      vault.write.vetoUnclaimedEpoch([1n], { account: owner.account }),
      "ChallengeWindowElapsed"
    );

    // Epoch 1 remains 100% claimable by Alice!
    const proof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      ep1Payout.toString(),
    ]) as Hex[];
    await vault.write.claimEpochReward([1n, ep1Payout, proof1], { account: alice.account });
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);
  });

  it("26. supports auto-compound periphery hooks (stakeFor, claimPassiveYieldTo, claimEpochRewardTo, claimEpochRewardsTo) with zero-address & reentrancy guards", async function () {
    const { vault, rdma, owner, keeper, alice, bob, carol, genesisTime, publicClient } =
      await deployConfiguredFixture();

    await owner.sendTransaction({ to: vault.address, value: parseEther("100") });

    // Zero-address, self-vault, and unauthorized-operator checks
    await rdma.write.mint([alice.account.address, parseEther("1000")]);
    await rdma.write.approve([vault.address, parseEther("1000")], { account: alice.account });
    await expectRevertWithError(
      vault.write.stakeFor([zeroAddress, parseEther("100")], { account: alice.account }),
      "InvalidRecipient"
    );
    await expectRevertWithError(
      vault.write.stakeFor([vault.address, parseEther("100")], { account: alice.account }),
      "InvalidRecipient"
    );
    await expectRevertWithError(
      vault.write.stakeFor([bob.account.address, parseEther("100")], { account: alice.account }),
      "UnauthorizedStakeOperator"
    );
    await expectRevertWithError(
      vault.write.setStakeOperator([zeroAddress, true], { account: bob.account }),
      "InvalidRecipient"
    );
    await expectRevertWithError(
      vault.write.claimPassiveYieldTo([zeroAddress], { account: alice.account }),
      "InvalidRecipient"
    );

    // Bob opts in Alice as stakeOperator, then Alice calls stakeFor(bob, 1000 RDMA)
    await vault.write.setStakeOperator([alice.account.address, true], { account: bob.account });
    expect(await vault.read.stakeOperators([bob.account.address, alice.account.address])).to.equal(
      true
    );
    await setNextTimestamp(genesisTime);
    await vault.write.stakeFor([bob.account.address, parseEther("1000")], {
      account: alice.account,
    });
    expect(await rdma.read.balanceOf([alice.account.address])).to.equal(0n);
    expect(await vault.read.stakedBalanceOf([alice.account.address])).to.equal(0n);
    expect(await vault.read.stakedBalanceOf([bob.account.address])).to.equal(parseEther("1000"));
    expect(await vault.read.totalStaked()).to.equal(parseEther("1000"));

    // Prepare Epoch 1 and Epoch 2 rewards for Alice, Bob & ReentrantClaimer
    const attacker = await hre.viem.deployContract("ReentrantClaimer");
    const aliceEp1 = parseEther("1");
    const bobEp1 = parseEther("2");
    const bobEp2 = parseEther("3");
    const attackerEp1 = parseEther("1");

    const tree1 = StandardMerkleTree.of(
      [
        [1n.toString(), alice.account.address, aliceEp1.toString()],
        [1n.toString(), bob.account.address, bobEp1.toString()],
        [1n.toString(), attacker.address, attackerEp1.toString()],
      ],
      ["uint256", "address", "uint256"]
    );
    const tree2 = StandardMerkleTree.of(
      [[2n.toString(), bob.account.address, bobEp2.toString()]],
      ["uint256", "address", "uint256"]
    );

    const t1 = genesisTime + EPOCH_DURATION;
    await setNextTimestamp(t1);
    await vault.write.finalizeEpoch(
      [1n, tree1.root as Hex, aliceEp1 + bobEp1 + attackerEp1, keccak256(toBytes("c1"))],
      { account: keeper.account }
    );
    const t2 = genesisTime + EPOCH_DURATION * 2n;
    await setNextTimestamp(t2);
    await vault.write.finalizeEpoch([2n, tree2.root as Hex, bobEp2, keccak256(toBytes("c2"))], {
      account: keeper.account,
    });

    // Also stake for attacker via authorized stakeFor so attacker accrues passive yield for reentrancy test
    await attacker.write.approveOperator([vault.address, alice.account.address, true]);
    await rdma.write.mint([alice.account.address, parseEther("1000")]);
    await rdma.write.approve([vault.address, parseEther("1000")], { account: alice.account });
    await vault.write.stakeFor([attacker.address, parseEther("1000")], { account: alice.account });

    // Advance past stream & challenge window
    await mineAtTimestamp(t2 + STREAM_DURATION);

    // Bob calls claimPassiveYieldTo(carol) -> Carol receives Bob's passive HYPE
    const expectedPassive = await vault.read.earnedPassive([bob.account.address]);
    expect(expectedPassive > 0n).to.equal(true);
    const carolBeforePassive = await publicClient.getBalance({ address: carol.account.address });
    await vault.write.claimPassiveYieldTo([carol.account.address], { account: bob.account });
    expect(
      (await publicClient.getBalance({ address: carol.account.address })) - carolBeforePassive
    ).to.equal(expectedPassive);

    // Zero-address checks on claimEpochRewardTo & claimEpochRewardsTo
    const bobProof1 = tree1.getProof([
      1n.toString(),
      bob.account.address,
      bobEp1.toString(),
    ]) as Hex[];
    const bobProof2 = tree2.getProof([
      2n.toString(),
      bob.account.address,
      bobEp2.toString(),
    ]) as Hex[];

    await expectRevertWithError(
      vault.write.claimEpochRewardTo([zeroAddress, 1n, bobEp1, bobProof1], {
        account: bob.account,
      }),
      "InvalidRecipient"
    );
    await expectRevertWithError(
      vault.write.claimEpochRewardsTo([zeroAddress, [1n, 2n], [bobEp1, bobEp2], [bobProof1, bobProof2]], {
        account: bob.account,
      }),
      "InvalidRecipient"
    );

    // Wrong sender cannot redirect Bob's proof via claimEpochRewardTo
    await expectRevertWithError(
      vault.write.claimEpochRewardTo([alice.account.address, 1n, bobEp1, bobProof1], {
        account: alice.account,
      }),
      "InvalidMerkleProof"
    );

    // Alice claims her single Epoch 1 reward directly to Carol via claimEpochRewardTo
    const aliceProof1 = tree1.getProof([
      1n.toString(),
      alice.account.address,
      aliceEp1.toString(),
    ]) as Hex[];
    const carolBeforeSingle = await publicClient.getBalance({ address: carol.account.address });
    await vault.write.claimEpochRewardTo([carol.account.address, 1n, aliceEp1, aliceProof1], {
      account: alice.account,
    });
    expect(
      (await publicClient.getBalance({ address: carol.account.address })) - carolBeforeSingle
    ).to.equal(aliceEp1);
    expect(await vault.read.claimed([1n, alice.account.address])).to.equal(true);

    // Bob claims Epoch 1 + Epoch 2 batch directly to Carol via claimEpochRewardsTo
    const carolBeforeBatch = await publicClient.getBalance({ address: carol.account.address });
    await vault.write.claimEpochRewardsTo(
      [carol.account.address, [1n, 2n], [bobEp1, bobEp2], [bobProof1, bobProof2]],
      { account: bob.account }
    );
    expect(
      (await publicClient.getBalance({ address: carol.account.address })) - carolBeforeBatch
    ).to.equal(bobEp1 + bobEp2);
    expect(await vault.read.claimed([1n, bob.account.address])).to.equal(true);
    expect(await vault.read.claimed([2n, bob.account.address])).to.equal(true);

    // Reentrancy attacks against claimPassiveYield & claimEpochRewardTo revert cleanly
    await expectRevertWithError(
      attacker.write.attackPassive([vault.address]),
      "NativeTransferFailed"
    );
    const attackerProof1 = tree1.getProof([
      1n.toString(),
      attacker.address,
      attackerEp1.toString(),
    ]) as Hex[];
    await expectRevertWithError(
      attacker.write.attackEpochRewardTo([vault.address, 1n, attackerEp1, attackerProof1]),
      "NativeTransferFailed"
    );
    expect(await publicClient.getBalance({ address: attacker.address })).to.equal(0n);
  });

  it("27. verifies v2 ABI exposes all Walk-Away Vault hooks while maintaining zero admin custody/escape functions", async function () {
    const artifact = await hre.artifacts.readArtifact("RademaVault");
    const functionNames: string[] = [];
    for (const entry of artifact.abi) {
      if (entry.type === "function") {
        functionNames.push(entry.name);
      }
    }

    // Forbidden admin escape / custody patterns MUST remain empty
    const forbiddenPattern = /sweep|withdraw|drain|rescue|emergency|pause|upgrade|mint|burn/i;
    expect(functionNames.filter((name) => forbiddenPattern.test(name))).to.deep.equal([]);

    // All required v2 surface functions are present
    const requiredV2 = [
      "PASSIVE_FEE_BPS",
      "STREAM_DURATION",
      "OPTIMISTIC_CLAIM_DELAY",
      "accountedArenaReserve",
      "passivePoolReserved",
      "pendingPassiveNoStakers",
      "rewardRateScaled",
      "streamPeriodFinish",
      "lastStreamUpdateTime",
      "rewardPerTokenStored",
      "userRewardPerTokenPaid",
      "passiveRewards",
      "lastTimeRewardApplicable",
      "rewardPerToken",
      "earnedPassive",
      "claimPassiveYield",
      "claimPassiveYieldTo",
      "vetoUnclaimedEpoch",
      "setStakeOperator",
      "stakeOperators",
      "stakeFor",
      "claimEpochRewardTo",
      "claimEpochRewardsTo",
    ];
    for (const fn of requiredV2) {
      expect(functionNames, `Missing required v2 function: ${fn}`).to.include(fn);
    }
  });

  it("28. blocks 1-wei stakeFor dwell-maturity griefing and prevents dust drips from stretching streamPeriodFinish", async function () {
    const { vault, rdma, owner, alice, bob, stranger, genesisTime, publicClient } =
      await deployConfiguredFixture();

    await rdma.write.mint([alice.account.address, parseEther("1000")]);
    await rdma.write.approve([vault.address, parseEther("1000")], { account: alice.account });
    await rdma.write.mint([stranger.account.address, parseEther("10")]);
    await rdma.write.approve([vault.address, parseEther("10")], { account: stranger.account });

    // Alice stakes and reaches 100% 4-hour dwell maturity
    await setNextTimestamp(genesisTime);
    await vault.write.stake([parseEther("1000")], { account: alice.account });
    const tMature = genesisTime + DWELL_MATURITY;
    await mineAtTimestamp(tMature);
    const [, entryBefore, matBefore] = await vault.read.currentDwellProgress([
      alice.account.address,
    ]);
    expect(matBefore).to.equal(10_000n);

    // Unauthorized attacker tries 1-wei stakeFor griefing -> blocked!
    await expectRevertWithError(
      vault.write.stakeFor([alice.account.address, 1n], { account: stranger.account }),
      "UnauthorizedStakeOperator"
    );

    // Operator revocation also immediately blocks further stakeFor calls
    await vault.write.setStakeOperator([bob.account.address, true], { account: alice.account });
    await vault.write.setStakeOperator([bob.account.address, false], { account: alice.account });
    await rdma.write.mint([bob.account.address, 10n]);
    await rdma.write.approve([vault.address, 10n], { account: bob.account });
    await expectRevertWithError(
      vault.write.stakeFor([alice.account.address, 1n], { account: bob.account }),
      "UnauthorizedStakeOperator"
    );

    // Alice's weightedEntryTime and 100% maturity remain untouched
    const [, entryAfter, matAfter] = await vault.read.currentDwellProgress([alice.account.address]);
    expect(entryAfter).to.equal(entryBefore);
    expect(matAfter).to.equal(10_000n);

    // Real fee pull starts 6-hour passive stream
    await owner.sendTransaction({ to: vault.address, value: parseEther("10") });
    await setNextTimestamp(tMature + 10n);
    await vault.write.pullMontraFees({ account: stranger.account });
    const initialFinish = await vault.read.streamPeriodFinish();
    expect(initialFinish).to.equal(tMature + 10n + STREAM_DURATION);

    // 1 hour later, attacker sends 100 wei dust + calls pullMontraFees -> streamPeriodFinish MUST NOT stretch!
    await owner.sendTransaction({ to: vault.address, value: 100n });
    await setNextTimestamp(tMature + 3_610n);
    await vault.write.pullMontraFees({ account: stranger.account });
    expect(await vault.read.streamPeriodFinish()).to.equal(initialFinish);

    // Exact 3-bucket solvency holds
    const [arena, passive, unclaimed, bal] = await Promise.all([
      vault.read.accountedArenaReserve(),
      vault.read.passivePoolReserved(),
      vault.read.totalUnclaimedAllocated(),
      publicClient.getBalance({ address: vault.address }),
    ]);
    expect(arena + passive + unclaimed).to.equal(bal);
  });

  it("29. rejects finalizeEpoch with NotConfigured prior to configureMontra and succeeds once locked", async function () {
    const [owner, keeper] = await hre.viem.getWalletClients();
    const now = await getLatestTimestamp();
    const genesisTime = now + 1_000n;

    const vault = await hre.viem.deployContract("RademaVault", [
      owner.account.address,
      keeper.account.address,
      genesisTime,
      EPOCH_DURATION,
    ]);

    await owner.sendTransaction({ to: vault.address, value: parseEther("20") });
    await mineAtTimestamp(genesisTime + EPOCH_DURATION);

    // Both non-zero and zero-payout finalization revert with NotConfigured before configureMontra
    await expectRevertWithError(
      vault.write.finalizeEpoch(
        [1n, keccak256(toBytes("unconfigured-root")), parseEther("1"), keccak256(toBytes("cid"))],
        { account: keeper.account }
      ),
      "NotConfigured"
    );
    await expectRevertWithError(
      vault.write.finalizeEpoch([1n, zeroHash, 0n, zeroHash], { account: keeper.account }),
      "NotConfigured"
    );

    // Once Montra is configured, finalizeEpoch succeeds cleanly
    const rdma = await hre.viem.deployContract("MockERC20", ["RADEMA", "RDMA"]);
    const splitter = await hre.viem.deployContract("MockFeeSplitter", [
      rdma.address,
      zeroAddress,
      [vault.address],
    ]);
    await vault.write.configureMontra([splitter.address], { account: owner.account });

    await vault.write.finalizeEpoch(
      [1n, keccak256(toBytes("configured-root")), parseEther("1"), keccak256(toBytes("cid"))],
      { account: keeper.account }
    );
    expect(await vault.read.lastFinalizedEpoch()).to.equal(1n);
  });
});
