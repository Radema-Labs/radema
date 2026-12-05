// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IRademaVaultClaim {
    function claimEpochReward(
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external;
    function claimEpochRewardTo(
        address recipient,
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external;
    function claimPassiveYield() external returns (uint256);
    function stake(uint256 amount) external;
    function setStakeOperator(address operator, bool approved) external;
}

/// @title ReentrantClaimer
/// @notice Malicious receiver contract that attempts to re-enter RademaVault claim functions during native payout.
contract ReentrantClaimer {
    IRademaVaultClaim private _vault;
    uint256 private _epochId;
    uint256 private _amount;
    bytes32[] private _proof;
    uint8 private _mode; // 1 = claimEpochReward, 2 = claimEpochRewardTo, 3 = claimPassiveYield
    bool private _armed;

    function attack(
        address vault,
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external {
        _vault = IRademaVaultClaim(vault);
        _epochId = epochId;
        _amount = amount;
        delete _proof;
        for (uint256 i = 0; i < proof.length; ++i) {
            _proof.push(proof[i]);
        }
        _mode = 1;
        _armed = true;
        _vault.claimEpochReward(epochId, amount, proof);
    }

    function attackEpochRewardTo(
        address vault,
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external {
        _vault = IRademaVaultClaim(vault);
        _epochId = epochId;
        _amount = amount;
        delete _proof;
        for (uint256 i = 0; i < proof.length; ++i) {
            _proof.push(proof[i]);
        }
        _mode = 2;
        _armed = true;
        _vault.claimEpochRewardTo(address(this), epochId, amount, proof);
    }

    function attackPassive(address vault) external {
        _vault = IRademaVaultClaim(vault);
        _mode = 3;
        _armed = true;
        _vault.claimPassiveYield();
    }

    function approveOperator(address vault, address operator, bool approved) external {
        IRademaVaultClaim(vault).setStakeOperator(operator, approved);
    }

    receive() external payable {
        if (_armed) {
            _armed = false;
            if (_mode == 1) {
                _vault.claimEpochReward(_epochId, _amount, _proof);
            } else if (_mode == 2) {
                _vault.claimEpochRewardTo(address(this), _epochId, _amount, _proof);
            } else if (_mode == 3) {
                _vault.claimPassiveYield();
            }
        }
    }
}
