// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockFeeOnTransferERC20
/// @notice Deflationary ERC-20 token that burns a percentage fee on every transfer.
contract MockFeeOnTransferERC20 is ERC20 {
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public immutable feeBps;

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 feeBps_
    ) ERC20(name_, symbol_) {
        feeBps = feeBps_;
    }

    /// @notice Mints `amount` tokens to `to` for test setup.
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && feeBps > 0) {
            uint256 fee = (value * feeBps) / BPS_DENOMINATOR;
            if (fee > 0) {
                super._update(from, address(0), fee);
                super._update(from, to, value - fee);
                return;
            }
        }
        super._update(from, to, value);
    }
}
