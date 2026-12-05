// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title IFeeSplitter
/// @notice Minimal interface for Montra's native-quote FeeSplitter on Elysium.
interface IFeeSplitter {
    function distribute() external returns (uint256 amount);
    function owed(address recipient) external view returns (uint256);
    function collect(address to, uint256 amount) external returns (uint256);
    function token() external view returns (address);
    function quote() external view returns (address);
    function recipients() external view returns (address[] memory);
    function shares() external view returns (uint256[] memory);
}

/// @title RademaVault
/// @notice Non-custodial, zero-lockup $RDMA staking, autonomous 30% passive HYPE streaming, and native HYPE Merkle epoch distribution vault.
/// @dev Enforces disjoint 3-bucket HYPE solvency (70% arena reserve / 30% O(1) passive stream / unclaimed epoch allocations),
///      on-chain TWAB + 4h dwell-maturity checkpoints, anti-dwell-laundering entry clamping,
///      15% EWMR per-epoch reserve cap (calibrated for 30-min / 1,800s Mainnet rounds), 1-hour optimistic challenge guard
///      with non-custodial owner veto, per-epoch claim isolation, 24h timelocked keeper rotation, auto-compound periphery hooks,
///      and zero owner sweep/drain/upgrade/pause functions.
contract RademaVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Constants & Immutables
    // -------------------------------------------------------------------------

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_EPOCH_BPS = 1_500;
    uint256 public constant PASSIVE_FEE_BPS = 3_000;
    uint256 public constant STREAM_DURATION = 6 hours;
    uint256 private constant STREAM_PRECISION = 1e18;
    uint256 private constant MIN_STREAM_EXTEND_WEI = 1e14;
    uint64 public constant OPTIMISTIC_CLAIM_DELAY = 1 hours;
    uint64 public constant KEEPER_TIMELOCK = 24 hours;
    uint64 public constant DWELL_MATURITY = 4 hours;
    uint64 public constant MIN_EPOCH_DURATION = 60;
    uint64 public constant MAX_EPOCH_DURATION = 7 days;

    uint64 public immutable genesisTime;
    uint64 public immutable epochDuration;

    // -------------------------------------------------------------------------
    // Storage Types
    // -------------------------------------------------------------------------

    struct Checkpoint {
        uint64 timestamp;
        uint64 weightedEntryTime;
        uint128 balance;
        uint256 twabIntegral;
        uint256 dwellWeightedIntegral;
    }

    struct EpochRecord {
        bytes32 merkleRoot;
        bytes32 snapshotCid;
        uint128 totalPayout;
        uint128 claimedAmount;
        uint64 finalizedAt;
        uint64 claimableAt;
        bool vetoed;
    }

    // -------------------------------------------------------------------------
    // State Variables
    // -------------------------------------------------------------------------

    IFeeSplitter public montraSplitter;
    bool public configLocked;
    IERC20 public rdmaToken;

    address public keeper;
    uint64 public lastFinalizedAt;
    address public pendingKeeper;
    uint64 public keeperEffectiveAt;

    uint256 public totalStaked;
    uint256 public lastFinalizedEpoch;
    uint256 public totalUnclaimedAllocated;

    uint256 public accountedArenaReserve;
    uint256 public passivePoolReserved;
    uint256 public pendingPassiveNoStakers;
    uint256 public rewardRateScaled;
    uint64 public streamPeriodFinish;
    uint64 public lastStreamUpdateTime;
    uint256 public rewardPerTokenStored;

    mapping(address => uint256) public userRewardPerTokenPaid;
    mapping(address => uint256) public passiveRewards;
    mapping(address => mapping(address => bool)) public stakeOperators;

    mapping(address => Checkpoint[]) private _checkpoints;
    mapping(uint256 => mapping(address => bytes32)) public commitments;
    mapping(uint256 => EpochRecord) public epochs;
    mapping(uint256 => mapping(address => bool)) public claimed;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event MontraConfigured(address indexed splitter, address indexed token);
    event MontraFeesPulled(address indexed caller, uint256 amount);
    event PassiveStreamNotified(uint256 amount, uint256 rewardRateScaled, uint64 periodFinish);
    event PassiveYieldClaimed(address indexed account, address indexed recipient, uint256 amount);
    event StakeOperatorUpdated(address indexed account, address indexed operator, bool approved);
    event Staked(
        address indexed user,
        uint256 amount,
        uint128 newBalance,
        uint64 weightedEntryTime,
        uint256 twabIntegral,
        uint64 timestamp
    );
    event Unstaked(
        address indexed user,
        uint256 amount,
        uint128 newBalance,
        uint64 weightedEntryTime,
        uint256 twabIntegral,
        uint64 timestamp
    );
    event StrategyCommitted(
        uint256 indexed epochId,
        address indexed strategist,
        bytes32 commitmentHash
    );
    event EpochFinalized(
        uint256 indexed epochId,
        bytes32 merkleRoot,
        uint128 totalPayout,
        bytes32 snapshotCid,
        uint64 finalizedAt
    );
    event EpochVetoedByOwner(
        uint256 indexed epochId,
        uint256 returnedToReserve,
        address indexed revokedKeeper
    );
    event RewardClaimed(uint256 indexed epochId, address indexed account, uint256 amount);
    event KeeperProposed(address indexed newKeeper, uint64 effectiveAt);
    event KeeperProposalCancelled(address indexed cancelledKeeper);
    event KeeperUpdated(address indexed oldKeeper, address indexed newKeeper);
    event KeeperRevoked(address indexed previousKeeper);

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------

    error InvalidKeeper();
    error InvalidRecipient();
    error UnauthorizedStakeOperator();
    error InvalidGenesisTime();
    error InvalidEpochDuration();
    error ConfigAlreadyLocked();
    error InvalidSplitter();
    error InvalidFeeSplitter();
    error NonNativeQuote();
    error VaultNotRecipient();
    error InvalidToken();
    error NotConfigured();
    error ZeroAmount();
    error FeeOnTransferNotSupported();
    error BalanceOverflow();
    error InsufficientStake();
    error FutureTimestamp();
    error InvalidEpochId();
    error EpochNotEnded();
    error InvalidCommitment();
    error EpochAlreadyStarted();
    error AlreadyCommitted();
    error OnlyKeeper();
    error InvalidEpochSequence();
    error InvalidEpochPayoutConfig();
    error PayoutOverflow();
    error PayoutCooldownActive();
    error ExceedsEpochCap();
    error EpochNotFinalized();
    error EpochInChallengeWindow();
    error EpochVetoed();
    error ChallengeWindowElapsed();
    error AlreadyClaimed();
    error InvalidMerkleProof();
    error EpochAllocationExceeded();
    error NativeTransferFailed();
    error ArrayLengthMismatch();
    error NoPendingKeeper();
    error TimelockNotElapsed();

    // -------------------------------------------------------------------------
    // Constructor & Native Receiver
    // -------------------------------------------------------------------------

    /// @param initialOwner Admin address with one-time Montra configuration and 24h timelocked keeper rotation rights.
    /// @param initialKeeper Off-chain settlement engine address authorized to finalize ended epochs.
    /// @param genesisTime_ Unix timestamp at which Epoch 1 opens.
    /// @param epochDuration_ Duration in seconds of every epoch (Mainnet default 1,800s; bounded by [MIN_EPOCH_DURATION, MAX_EPOCH_DURATION]).
    constructor(
        address initialOwner,
        address initialKeeper,
        uint64 genesisTime_,
        uint64 epochDuration_
    ) Ownable(initialOwner) {
        if (initialKeeper == address(0)) revert InvalidKeeper();
        if (genesisTime_ == 0) revert InvalidGenesisTime();
        if (epochDuration_ < MIN_EPOCH_DURATION || epochDuration_ > MAX_EPOCH_DURATION) {
            revert InvalidEpochDuration();
        }

        keeper = initialKeeper;
        genesisTime = genesisTime_;
        epochDuration = epochDuration_;
    }

    /// @notice Accepts native HYPE transfers with zero gas overhead so 2,300-gas and `.call` transfers always succeed.
    receive() external payable {}

    // -------------------------------------------------------------------------
    // One-Time Montra FeeSplitter Configuration & Fee Pull
    // -------------------------------------------------------------------------

    /// @notice Permanently binds the vault to a verified native-quote Montra FeeSplitter and its $RDMA token.
    /// @param splitter Address of the deployed Montra FeeSplitter contract.
    function configureMontra(address splitter) external onlyOwner {
        if (configLocked) revert ConfigAlreadyLocked();
        if (splitter == address(0) || splitter.code.length == 0) revert InvalidSplitter();

        IFeeSplitter fs = IFeeSplitter(splitter);
        if (fs.quote() != address(0)) revert NonNativeQuote();

        address[] memory recips = fs.recipients();
        uint256[] memory sh = fs.shares();
        if (recips.length != sh.length) revert InvalidFeeSplitter();

        bool isRecipient = false;
        uint256 vaultShare = 0;
        for (uint256 i = 0; i < recips.length; ++i) {
            if (recips[i] == address(this)) {
                isRecipient = true;
                vaultShare += sh[i];
            }
        }
        if (!isRecipient) revert VaultNotRecipient();
        if (vaultShare == 0) revert InvalidFeeSplitter();

        address tokenAddr = fs.token();
        if (tokenAddr == address(0) || tokenAddr.code.length == 0) revert InvalidToken();

        montraSplitter = fs;
        rdmaToken = IERC20(tokenAddr);
        configLocked = true;

        emit MontraConfigured(splitter, tokenAddr);
    }

    /// @notice Permissionlessly pulls accrued native HYPE creator fees from Montra FeeSplitter and partitions 70/30 between arena reserve and passive stream.
    /// @return received Exact native HYPE wei credited to this vault.
    function pullMontraFees() external nonReentrant returns (uint256 received) {
        if (!configLocked) revert NotConfigured();

        uint256 balanceBefore = address(this).balance;
        // Montra distribute() may revert if the pool has zero pending dust; collect() remains callable regardless.
        try montraSplitter.distribute() {} catch {}

        uint256 owedAmount = montraSplitter.owed(address(this));
        if (owedAmount > 0) {
            montraSplitter.collect(address(this), owedAmount);
        }

        received = address(this).balance - balanceBefore;
        if (received > 0) {
            emit MontraFeesPulled(msg.sender, received);
        }

        _syncIncomingFees();
    }

    // -------------------------------------------------------------------------
    // Zero-Lockup Staking & TWAB Checkpointing
    // -------------------------------------------------------------------------

    /// @notice Grants or revokes permission for an external operator (e.g. auto-compound periphery) to call `stakeFor` on caller's behalf.
    /// @param operator External contract or wallet allowed to stake on caller's behalf.
    /// @param approved True to authorize, false to revoke.
    function setStakeOperator(address operator, bool approved) external {
        if (operator == address(0)) revert InvalidRecipient();
        stakeOperators[msg.sender][operator] = approved;
        emit StakeOperatorUpdated(msg.sender, operator, approved);
    }

    /// @notice Stakes $RDMA tokens for caller and records a TWAB + anti-dwell-laundering checkpoint.
    /// @param amount Quantity of $RDMA tokens to stake.
    function stake(uint256 amount) external nonReentrant {
        _stakeInternal(msg.sender, msg.sender, amount);
    }

    /// @notice Stakes $RDMA tokens pulled from caller on behalf of `beneficiary` (requires opt-in operator approval unless caller == beneficiary).
    /// @param beneficiary Account receiving the staked balance, dwell checkpoints, and passive stream share.
    /// @param amount Quantity of $RDMA tokens to stake.
    function stakeFor(address beneficiary, uint256 amount) external nonReentrant {
        if (beneficiary == address(0) || beneficiary == address(this)) revert InvalidRecipient();
        if (beneficiary != msg.sender && !stakeOperators[beneficiary][msg.sender]) {
            revert UnauthorizedStakeOperator();
        }
        _stakeInternal(msg.sender, beneficiary, amount);
    }

    /// @notice Unstakes $RDMA immediately with zero lockup, preserving weightedEntryTime across partial and full exits.
    /// @param amount Quantity of $RDMA tokens to unstake.
    function unstake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();

        Checkpoint[] storage cps = _checkpoints[msg.sender];
        uint256 len = cps.length;
        if (len == 0) revert InsufficientStake();

        Checkpoint storage last = cps[len - 1];
        uint128 oldBal = last.balance;
        if (amount > oldBal) revert InsufficientStake();

        _syncIncomingFees();
        _updatePassiveReward(msg.sender);

        uint64 nowTs = uint64(block.timestamp);
        uint128 newBal = uint128(uint256(oldBal) - amount);
        uint256 newInt = last.twabIntegral + uint256(oldBal) * uint256(nowTs - last.timestamp);
        uint256 newDwellInt = last.dwellWeightedIntegral +
            _dwellIntegralDelta(oldBal, last.weightedEntryTime, last.timestamp, nowTs);
        uint64 preservedEntry = last.weightedEntryTime;

        _writeCheckpoint(cps, len, nowTs, preservedEntry, newBal, newInt, newDwellInt);
        totalStaked -= amount;

        if (totalStaked == 0 && block.timestamp < streamPeriodFinish && rewardRateScaled > 0) {
            uint256 unstreamed = (uint256(streamPeriodFinish - block.timestamp) * rewardRateScaled) /
                STREAM_PRECISION;
            pendingPassiveNoStakers += unstreamed;
            rewardRateScaled = 0;
            streamPeriodFinish = nowTs;
            lastStreamUpdateTime = nowTs;
        }

        rdmaToken.safeTransfer(msg.sender, amount);

        emit Unstaked(msg.sender, amount, newBal, preservedEntry, newInt, nowTs);
    }

    // -------------------------------------------------------------------------
    // Autonomous 30% Passive Native HYPE Stream Claims
    // -------------------------------------------------------------------------

    /// @notice Claims caller's accrued passive native HYPE yield in O(1) gas.
    /// @return amount Exact native HYPE wei transferred to caller.
    function claimPassiveYield() external nonReentrant returns (uint256 amount) {
        return _claimPassive(msg.sender, msg.sender);
    }

    /// @notice Claims caller's accrued passive native HYPE yield and forwards it to `recipient` (auto-compound periphery hook).
    /// @param recipient Non-zero address receiving caller's passive native HYPE yield.
    /// @return amount Exact native HYPE wei transferred to `recipient`.
    function claimPassiveYieldTo(address recipient) external nonReentrant returns (uint256 amount) {
        if (recipient == address(0)) revert InvalidRecipient();
        return _claimPassive(msg.sender, recipient);
    }

    // -------------------------------------------------------------------------
    // TWAB, Dwell, Passive Stream & Epoch Views
    // -------------------------------------------------------------------------

    /// @notice Returns the current staked $RDMA balance of `user`.
    function stakedBalanceOf(address user) public view returns (uint128) {
        Checkpoint[] storage cps = _checkpoints[user];
        uint256 len = cps.length;
        return len == 0 ? 0 : cps[len - 1].balance;
    }

    /// @notice Returns the latest timestamp applicable to the active 6-hour passive HYPE stream.
    function lastTimeRewardApplicable() public view returns (uint64) {
        uint64 nowTs = uint64(block.timestamp);
        return nowTs < streamPeriodFinish ? nowTs : streamPeriodFinish;
    }

    /// @notice Returns cumulative passive native HYPE reward per staked $RDMA token (scaled by 1e18).
    function rewardPerToken() public view returns (uint256) {
        if (totalStaked == 0) {
            return rewardPerTokenStored;
        }
        uint64 applicable = lastTimeRewardApplicable();
        if (applicable <= lastStreamUpdateTime) {
            return rewardPerTokenStored;
        }
        return
            rewardPerTokenStored +
            ((uint256(applicable - lastStreamUpdateTime) * rewardRateScaled) / totalStaked);
    }

    /// @notice Returns `account`'s currently claimable passive native HYPE yield in wei.
    function earnedPassive(address account) public view returns (uint256) {
        return
            (uint256(stakedBalanceOf(account)) *
                (rewardPerToken() - userRewardPerTokenPaid[account])) /
            STREAM_PRECISION +
            passiveRewards[account];
    }

    /// @notice Returns the number of stored checkpoints for `user`.
    function checkpointCount(address user) external view returns (uint256) {
        return _checkpoints[user].length;
    }

    /// @notice Returns the checkpoint at `index` for `user`.
    function checkpointAt(address user, uint256 index) external view returns (Checkpoint memory) {
        return _checkpoints[user][index];
    }

    /// @notice Computes the cumulative TWAB integral and balance state of `user` at any past or present `timestamp`.
    function twabAt(
        address user,
        uint64 timestamp
    )
        public
        view
        returns (
            uint256 twabIntegral,
            uint128 balance,
            uint64 weightedEntryTime,
            uint64 lastUpdateTime
        )
    {
        (twabIntegral, , balance, weightedEntryTime, lastUpdateTime) = dwellWeightedAt(
            user,
            timestamp
        );
    }

    /// @notice Computes cumulative TWAB and exact dwell-weighted integrals (scaled by 2 * DWELL_MATURITY) at `timestamp`.
    function dwellWeightedAt(
        address user,
        uint64 timestamp
    )
        public
        view
        returns (
            uint256 twabIntegral,
            uint256 dwellWeightedIntegral,
            uint128 balance,
            uint64 weightedEntryTime,
            uint64 lastUpdateTime
        )
    {
        if (timestamp > block.timestamp) revert FutureTimestamp();

        Checkpoint[] storage cps = _checkpoints[user];
        uint256 len = cps.length;
        if (len == 0 || timestamp < cps[0].timestamp) {
            return (0, 0, 0, 0, 0);
        }

        uint256 low = 0;
        uint256 high = len;
        while (low < high) {
            uint256 mid = (low + high) >> 1;
            if (cps[mid].timestamp <= timestamp) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }

        Checkpoint storage cp = cps[low - 1];
        twabIntegral = cp.twabIntegral + uint256(cp.balance) * uint256(timestamp - cp.timestamp);
        dwellWeightedIntegral =
            cp.dwellWeightedIntegral +
            _dwellIntegralDelta(cp.balance, cp.weightedEntryTime, cp.timestamp, timestamp);
        balance = cp.balance;
        weightedEntryTime = cp.weightedEntryTime;
        lastUpdateTime = cp.timestamp;
    }

    /// @notice Computes the exact continuous dwell-weighted holder score for `user` over a completed 1-indexed `epochId`.
    function holderWeightForEpoch(
        address user,
        uint256 epochId
    ) external view returns (uint256 effectiveWeight, uint256 twab, uint256 maturityBps) {
        if (epochId == 0) revert InvalidEpochId();

        uint64 tStart = epochStartTime(epochId);
        uint64 tEnd = epochEndTime(epochId);
        if (block.timestamp < tEnd) revert EpochNotEnded();

        (uint256 intStart, uint256 dwellIntStart, , , ) = dwellWeightedAt(user, tStart);
        (uint256 intEnd, uint256 dwellIntEnd, , , ) = dwellWeightedAt(user, tEnd);

        uint256 dur = uint256(tEnd - tStart);
        twab = (intEnd - intStart) / dur;
        if (twab == 0) return (0, 0, 0);

        effectiveWeight = (dwellIntEnd - dwellIntStart) / (2 * uint256(DWELL_MATURITY) * dur);
        uint256 derivedBps = (effectiveWeight * BPS_DENOMINATOR) / twab;
        maturityBps = derivedBps > BPS_DENOMINATOR ? BPS_DENOMINATOR : derivedBps;
    }

    /// @notice Returns the live dwell progress of `user`'s active stake.
    function currentDwellProgress(
        address user
    ) external view returns (uint128 balance, uint64 weightedEntryTime, uint256 maturityBps) {
        Checkpoint[] storage cps = _checkpoints[user];
        uint256 len = cps.length;
        if (len == 0) return (0, 0, 0);

        Checkpoint storage last = cps[len - 1];
        if (last.balance == 0) return (0, 0, 0);

        balance = last.balance;
        weightedEntryTime = last.weightedEntryTime;
        uint256 dwell = block.timestamp > weightedEntryTime
            ? block.timestamp - weightedEntryTime
            : 0;
        uint256 clampedDwell = dwell > DWELL_MATURITY ? DWELL_MATURITY : dwell;
        maturityBps = (clampedDwell * BPS_DENOMINATOR) / DWELL_MATURITY;
    }

    /// @notice Returns the current 1-indexed epoch ID, or 0 prior to `genesisTime`.
    function currentEpochId() public view returns (uint256) {
        if (block.timestamp < genesisTime) return 0;
        return ((block.timestamp - genesisTime) / epochDuration) + 1;
    }

    /// @notice Returns the opening timestamp of 1-indexed `epochId`.
    function epochStartTime(uint256 epochId) public view returns (uint64) {
        if (epochId == 0) revert InvalidEpochId();
        uint256 ts = uint256(genesisTime) + (epochId - 1) * uint256(epochDuration);
        if (ts > type(uint64).max) revert InvalidEpochId();
        return uint64(ts);
    }

    /// @notice Returns the closing timestamp of 1-indexed `epochId`.
    function epochEndTime(uint256 epochId) public view returns (uint64) {
        if (epochId == 0) revert InvalidEpochId();
        uint256 ts = uint256(genesisTime) + epochId * uint256(epochDuration);
        if (ts > type(uint64).max) revert InvalidEpochId();
        return uint64(ts);
    }

    /// @notice Returns live arena reserve balance (accountedArenaReserve + 70% of any unsynced incoming native HYPE).
    function availableReserve() public view returns (uint256) {
        uint256 bal = address(this).balance;
        uint256 accounted = accountedArenaReserve + passivePoolReserved + totalUnclaimedAllocated;
        if (bal <= accounted) {
            return accountedArenaReserve;
        }
        uint256 unsynced = bal - accounted;
        uint256 passiveAdd = (unsynced * PASSIVE_FEE_BPS) / BPS_DENOMINATOR;
        return accountedArenaReserve + (unsynced - passiveAdd);
    }

    /// @notice Returns the maximum native HYPE payout allowed for the next finalized epoch (15% EWMR cap against arena reserve).
    function maxEpochPayout() external view returns (uint256) {
        return (availableReserve() * MAX_EPOCH_BPS) / BPS_DENOMINATOR;
    }

    // -------------------------------------------------------------------------
    // Zero-Hindsight Strategy Commitments & Epoch Finalization
    // -------------------------------------------------------------------------

    /// @notice Locks an immutable strategy commitment hash for a future epoch before it opens.
    /// @param epochId 1-indexed target epoch that has not started yet.
    /// @param commitmentHash Keccak-256 hash of the strategy payload + salt.
    function commitStrategy(uint256 epochId, bytes32 commitmentHash) external {
        if (epochId == 0) revert InvalidEpochId();
        if (commitmentHash == bytes32(0)) revert InvalidCommitment();
        if (block.timestamp >= epochStartTime(epochId)) revert EpochAlreadyStarted();
        if (commitments[epochId][msg.sender] != bytes32(0)) revert AlreadyCommitted();

        commitments[epochId][msg.sender] = commitmentHash;
        emit StrategyCommitted(epochId, msg.sender, commitmentHash);
    }

    /// @notice Finalizes the next sequential ended epoch with its Merkle root, payout budget, and snapshot CID (subject to 1-hour optimistic challenge window).
    function finalizeEpoch(
        uint256 epochId,
        bytes32 merkleRoot,
        uint256 totalEpochPayout,
        bytes32 snapshotCid
    ) external {
        if (!configLocked) revert NotConfigured();
        if (msg.sender != keeper) revert OnlyKeeper();
        if (epochId != lastFinalizedEpoch + 1) revert InvalidEpochSequence();
        if (block.timestamp < epochEndTime(epochId)) revert EpochNotEnded();

        _syncIncomingFees();

        uint64 nowTs = uint64(block.timestamp);
        uint64 claimableAtTs;

        if (totalEpochPayout == 0) {
            if (merkleRoot != bytes32(0)) revert InvalidEpochPayoutConfig();
        } else {
            if (merkleRoot == bytes32(0) || snapshotCid == bytes32(0)) {
                revert InvalidEpochPayoutConfig();
            }
            if (totalEpochPayout > type(uint128).max) revert PayoutOverflow();
            // Half-epoch cooldown self-heals clock drift and drains post-veto backlogs at 2x speed while bounding rogue bursts within OPTIMISTIC_CLAIM_DELAY.
            if (
                lastFinalizedAt != 0 &&
                uint256(nowTs) < uint256(lastFinalizedAt) + uint256(epochDuration) / 2
            ) {
                revert PayoutCooldownActive();
            }

            uint256 maxAllowed = (accountedArenaReserve * MAX_EPOCH_BPS) / BPS_DENOMINATOR;
            if (totalEpochPayout > maxAllowed) revert ExceedsEpochCap();

            accountedArenaReserve -= totalEpochPayout;
            totalUnclaimedAllocated += totalEpochPayout;
            lastFinalizedAt = nowTs;
            claimableAtTs = nowTs + OPTIMISTIC_CLAIM_DELAY;
        }

        lastFinalizedEpoch = epochId;

        epochs[epochId] = EpochRecord({
            merkleRoot: merkleRoot,
            snapshotCid: snapshotCid,
            totalPayout: uint128(totalEpochPayout),
            claimedAmount: 0,
            finalizedAt: nowTs,
            claimableAt: claimableAtTs,
            vetoed: false
        });

        emit EpochFinalized(
            epochId,
            merkleRoot,
            uint128(totalEpochPayout),
            snapshotCid,
            nowTs
        );
    }

    /// @notice Non-custodial veto of a rogue finalized epoch strictly before its 1-hour challenge window expires.
    /// @dev Returns 100% of the epoch allocation to `accountedArenaReserve` (zero HYPE leaves the vault) and revokes the keeper.
    function vetoUnclaimedEpoch(uint256 epochId) external onlyOwner {
        if (epochId == 0 || epochId > lastFinalizedEpoch) revert EpochNotFinalized();

        EpochRecord storage ep = epochs[epochId];
        if (ep.vetoed) revert EpochVetoed();
        if (ep.totalPayout == 0 || ep.claimableAt == 0) revert InvalidEpochPayoutConfig();
        if (block.timestamp >= ep.claimableAt) revert ChallengeWindowElapsed();

        ep.vetoed = true;
        ep.merkleRoot = bytes32(0);

        uint256 returned = uint256(ep.totalPayout);
        totalUnclaimedAllocated -= returned;
        accountedArenaReserve += returned;

        address prevKeeper = keeper;
        if (prevKeeper != address(0)) {
            keeper = address(0);
            emit KeeperRevoked(prevKeeper);
        }

        emit EpochVetoedByOwner(epochId, returned, prevKeeper);
    }

    // -------------------------------------------------------------------------
    // Merkle Reward Claims (Single, Batch & Auto-Compound Recipient Hooks)
    // -------------------------------------------------------------------------

    /// @notice Claims caller's native HYPE reward for a single finalized epoch after its 1-hour optimistic delay.
    function claimEpochReward(
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external nonReentrant {
        _claimEpochRewardInternal(msg.sender, msg.sender, epochId, amount, proof);
    }

    /// @notice Claims caller's native HYPE reward for a single finalized epoch and forwards it to `recipient`.
    function claimEpochRewardTo(
        address recipient,
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external nonReentrant {
        if (recipient == address(0)) revert InvalidRecipient();
        _claimEpochRewardInternal(msg.sender, recipient, epochId, amount, proof);
    }

    /// @notice Claims caller's native HYPE rewards across multiple finalized epochs in a single transaction.
    function claimEpochRewards(
        uint256[] calldata epochIds,
        uint256[] calldata amounts,
        bytes32[][] calldata proofs
    ) external nonReentrant {
        _claimEpochRewardsInternal(msg.sender, msg.sender, epochIds, amounts, proofs);
    }

    /// @notice Claims caller's native HYPE rewards across multiple finalized epochs and forwards total HYPE to `recipient`.
    function claimEpochRewardsTo(
        address recipient,
        uint256[] calldata epochIds,
        uint256[] calldata amounts,
        bytes32[][] calldata proofs
    ) external nonReentrant {
        if (recipient == address(0)) revert InvalidRecipient();
        _claimEpochRewardsInternal(msg.sender, recipient, epochIds, amounts, proofs);
    }

    // -------------------------------------------------------------------------
    // 24-Hour Timelocked Keeper Rotation
    // -------------------------------------------------------------------------

    /// @notice Immediately revokes the active keeper to halt epoch finalization without affecting user staking or claims.
    function revokeKeeper() external onlyOwner {
        address previousKeeper = keeper;
        if (previousKeeper == address(0)) revert InvalidKeeper();

        keeper = address(0);
        emit KeeperRevoked(previousKeeper);
    }

    /// @notice Schedules a replacement keeper that becomes executable after KEEPER_TIMELOCK (24 hours).
    function proposeKeeper(address newKeeper) external onlyOwner {
        if (newKeeper == address(0)) revert InvalidKeeper();

        uint64 effectiveAt = uint64(block.timestamp) + KEEPER_TIMELOCK;
        pendingKeeper = newKeeper;
        keeperEffectiveAt = effectiveAt;

        emit KeeperProposed(newKeeper, effectiveAt);
    }

    /// @notice Cancels an active pending keeper rotation proposal.
    function cancelKeeperProposal() external onlyOwner {
        address cancelled = pendingKeeper;
        if (cancelled == address(0)) revert NoPendingKeeper();

        pendingKeeper = address(0);
        keeperEffectiveAt = 0;

        emit KeeperProposalCancelled(cancelled);
    }

    /// @notice Permissionlessly activates the pending keeper once the 24-hour timelock has elapsed.
    function executeKeeper() external {
        address nextKeeper = pendingKeeper;
        if (nextKeeper == address(0)) revert NoPendingKeeper();
        if (block.timestamp < keeperEffectiveAt) revert TimelockNotElapsed();

        address oldKeeper = keeper;
        keeper = nextKeeper;
        pendingKeeper = address(0);
        keeperEffectiveAt = 0;

        emit KeeperUpdated(oldKeeper, nextKeeper);
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _stakeInternal(address payer, address beneficiary, uint256 amount) private {
        if (!configLocked) revert NotConfigured();
        if (beneficiary == address(0) || beneficiary == address(this)) revert InvalidRecipient();
        if (amount == 0) revert ZeroAmount();

        {
            uint256 tokenBalBefore = rdmaToken.balanceOf(address(this));
            rdmaToken.safeTransferFrom(payer, address(this), amount);
            if (rdmaToken.balanceOf(address(this)) - tokenBalBefore != amount) {
                revert FeeOnTransferNotSupported();
            }
        }

        _syncIncomingFees();
        _updatePassiveReward(beneficiary);

        Checkpoint[] storage cps = _checkpoints[beneficiary];
        uint256 len = cps.length;
        uint64 nowTs = uint64(block.timestamp);

        uint128 oldBal;
        uint64 oldTs;
        uint64 oldEntry;
        uint256 oldInt;
        uint256 oldDwellInt;

        if (len > 0) {
            Checkpoint storage last = cps[len - 1];
            oldBal = last.balance;
            oldTs = last.timestamp;
            oldEntry = last.weightedEntryTime;
            oldInt = last.twabIntegral;
            oldDwellInt = last.dwellWeightedIntegral;
        }

        uint256 newBal256 = uint256(oldBal) + amount;
        if (newBal256 > type(uint128).max) revert BalanceOverflow();

        uint256 newInt = oldInt + uint256(oldBal) * uint256(nowTs - oldTs);
        uint256 newDwellInt = oldDwellInt + _dwellIntegralDelta(oldBal, oldEntry, oldTs, nowTs);
        uint64 newEntry = _computeWeightedEntry(oldBal, oldEntry, amount, newBal256, nowTs);

        _writeCheckpoint(cps, len, nowTs, newEntry, uint128(newBal256), newInt, newDwellInt);
        totalStaked += amount;

        if (pendingPassiveNoStakers > 0) {
            _notifyPassiveReward(0);
        }

        emit Staked(beneficiary, amount, uint128(newBal256), newEntry, newInt, nowTs);
    }

    function _updatePassiveReward(address account) private {
        rewardPerTokenStored = rewardPerToken();
        lastStreamUpdateTime = lastTimeRewardApplicable();
        if (account != address(0)) {
            passiveRewards[account] = earnedPassive(account);
            userRewardPerTokenPaid[account] = rewardPerTokenStored;
        }
    }

    function _syncIncomingFees() private {
        uint256 accounted = accountedArenaReserve + passivePoolReserved + totalUnclaimedAllocated;
        uint256 bal = address(this).balance;
        if (bal <= accounted) return;

        uint256 delta = bal - accounted;
        uint256 passiveAdd = (delta * PASSIVE_FEE_BPS) / BPS_DENOMINATOR;
        uint256 arenaAdd = delta - passiveAdd;

        accountedArenaReserve += arenaAdd;
        passivePoolReserved += passiveAdd;

        if (passiveAdd > 0) {
            _notifyPassiveReward(passiveAdd);
        }
    }

    function _notifyPassiveReward(uint256 passiveAdd) private {
        rewardPerTokenStored = rewardPerToken();
        lastStreamUpdateTime = lastTimeRewardApplicable();

        uint64 nowTs = uint64(block.timestamp);
        if (totalStaked == 0) {
            pendingPassiveNoStakers += passiveAdd;
            rewardRateScaled = 0;
            streamPeriodFinish = nowTs;
            lastStreamUpdateTime = nowTs;
            return;
        }

        uint256 totalToStream = passiveAdd + pendingPassiveNoStakers;
        pendingPassiveNoStakers = 0;

        uint256 leftoverScaled;
        if (nowTs < streamPeriodFinish) {
            uint256 remaining = uint256(streamPeriodFinish - nowTs);
            leftoverScaled = remaining * rewardRateScaled;
            // Prevent dust transfers from endlessly stretching an active stream's finish timestamp.
            if (totalToStream < MIN_STREAM_EXTEND_WEI) {
                rewardRateScaled = (totalToStream * STREAM_PRECISION + leftoverScaled) / remaining;
                lastStreamUpdateTime = nowTs;
                emit PassiveStreamNotified(totalToStream, rewardRateScaled, streamPeriodFinish);
                return;
            }
        }

        rewardRateScaled = (totalToStream * STREAM_PRECISION + leftoverScaled) / STREAM_DURATION;
        lastStreamUpdateTime = nowTs;
        streamPeriodFinish = nowTs + uint64(STREAM_DURATION);

        emit PassiveStreamNotified(totalToStream, rewardRateScaled, streamPeriodFinish);
    }

    function _claimPassive(address account, address recipient) private returns (uint256 owed) {
        _syncIncomingFees();
        _updatePassiveReward(account);

        owed = passiveRewards[account];
        if (owed > passivePoolReserved) {
            owed = passivePoolReserved;
        }
        if (owed == 0) revert ZeroAmount();

        passiveRewards[account] = 0;
        passivePoolReserved -= owed;

        (bool ok, ) = payable(recipient).call{value: owed}("");
        if (!ok) revert NativeTransferFailed();

        emit PassiveYieldClaimed(account, recipient, owed);
    }

    function _claimEpochRewardInternal(
        address account,
        address recipient,
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) private {
        _verifyAndRecordClaim(epochId, account, amount, proof);

        (bool ok, ) = payable(recipient).call{value: amount}("");
        if (!ok) revert NativeTransferFailed();
    }

    function _claimEpochRewardsInternal(
        address account,
        address recipient,
        uint256[] calldata epochIds,
        uint256[] calldata amounts,
        bytes32[][] calldata proofs
    ) private {
        uint256 len = epochIds.length;
        if (len == 0) revert ZeroAmount();
        if (len != amounts.length || len != proofs.length) revert ArrayLengthMismatch();

        uint256 totalAmount;
        for (uint256 i = 0; i < len; ++i) {
            _verifyAndRecordClaim(epochIds[i], account, amounts[i], proofs[i]);
            totalAmount += amounts[i];
        }

        (bool ok, ) = payable(recipient).call{value: totalAmount}("");
        if (!ok) revert NativeTransferFailed();
    }

    function _computeWeightedEntry(
        uint128 oldBal,
        uint64 oldEntry,
        uint256 addedAmount,
        uint256 newBal,
        uint64 nowTs
    ) private pure returns (uint64) {
        if (oldBal == 0) {
            return nowTs;
        }
        // Clamp historical entry time to DWELL_MATURITY window so old dust cannot launder fresh top-ups.
        uint64 minEntry = nowTs > DWELL_MATURITY ? nowTs - DWELL_MATURITY : 0;
        uint64 effOldEntry = oldEntry > minEntry ? oldEntry : minEntry;
        return
            uint64(
                (uint256(oldBal) * uint256(effOldEntry) + addedAmount * uint256(nowTs) + newBal - 1) /
                    newBal
            );
    }

    function _dwellIntegralDelta(
        uint128 bal,
        uint64 entryTime,
        uint64 t0,
        uint64 t1
    ) internal pure returns (uint256) {
        if (bal == 0 || t1 <= t0) return 0;

        uint256 b256 = uint256(bal);
        uint256 e = uint256(entryTime);
        uint256 d = uint256(DWELL_MATURITY);
        uint256 m = e + d;
        uint256 start = uint256(t0);
        uint256 end = uint256(t1);

        uint256 delta;

        // Ramp sub-interval [a, b] = [max(t0, E), min(t1, M)]
        uint256 a = start > e ? start : e;
        uint256 b = end < m ? end : m;
        if (b > a) {
            delta += b256 * ((a - e) + (b - e)) * (b - a);
        }

        // Mature sub-interval [c, end] = [max(t0, M), t1]
        uint256 c = start > m ? start : m;
        if (end > c) {
            delta += 2 * d * b256 * (end - c);
        }

        return delta;
    }

    function _writeCheckpoint(
        Checkpoint[] storage cps,
        uint256 len,
        uint64 nowTs,
        uint64 newEntry,
        uint128 newBal,
        uint256 newInt,
        uint256 newDwellInt
    ) private {
        if (len > 0 && cps[len - 1].timestamp == nowTs) {
            Checkpoint storage slot = cps[len - 1];
            slot.weightedEntryTime = newEntry;
            slot.balance = newBal;
            slot.twabIntegral = newInt;
            slot.dwellWeightedIntegral = newDwellInt;
        } else {
            cps.push(
                Checkpoint({
                    timestamp: nowTs,
                    weightedEntryTime: newEntry,
                    balance: newBal,
                    twabIntegral: newInt,
                    dwellWeightedIntegral: newDwellInt
                })
            );
        }
    }

    function _verifyAndRecordClaim(
        uint256 epochId,
        address account,
        uint256 amount,
        bytes32[] calldata proof
    ) private {
        if (epochId == 0 || epochId > lastFinalizedEpoch) revert EpochNotFinalized();
        if (amount == 0) revert ZeroAmount();
        if (claimed[epochId][account]) revert AlreadyClaimed();

        EpochRecord storage ep = epochs[epochId];
        if (ep.vetoed) revert EpochVetoed();
        if (ep.claimableAt > 0 && block.timestamp < ep.claimableAt) {
            revert EpochInChallengeWindow();
        }
        if (ep.merkleRoot == bytes32(0)) revert InvalidMerkleProof();

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(epochId, account, amount))));
        if (!MerkleProof.verifyCalldata(proof, ep.merkleRoot, leaf)) {
            revert InvalidMerkleProof();
        }

        uint256 newClaimed = uint256(ep.claimedAmount) + amount;
        if (newClaimed > ep.totalPayout) revert EpochAllocationExceeded();

        ep.claimedAmount = uint128(newClaimed);
        claimed[epochId][account] = true;
        totalUnclaimedAllocated -= amount;

        emit RewardClaimed(epochId, account, amount);
    }
}
