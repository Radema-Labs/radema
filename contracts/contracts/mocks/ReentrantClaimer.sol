// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IRademaVaultClaim {
    function claimEpochReward(
        uint256 epochId,
        uint256 amount,
        bytes32[] calldata proof
    ) external;
}

/// @title ReentrantClaimer
/// @notice Malicious receiver contract that attempts to re-enter RademaVault.claimEpochReward during native payout.
contract ReentrantClaimer {
    IRademaVaultClaim private _vault;
    uint256 private _epochId;
    uint256 private _amount;
    bytes32[] private _proof;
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
        _armed = true;
        _vault.claimEpochReward(epochId, amount, proof);
    }

    receive() external payable {
        if (_armed) {
            _armed = false;
            _vault.claimEpochReward(_epochId, _amount, _proof);
        }
    }
}
