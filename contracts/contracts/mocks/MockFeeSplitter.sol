// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MockFeeSplitter
/// @notice Configurable Montra FeeSplitter mock supporting native HYPE fee collection and fault injection.
contract MockFeeSplitter {
    error DistributeReverted();
    error InsufficientOwed();
    error TransferFailed();

    address private _token;
    address private _quote;
    address[] private _recipients;
    uint256[] private _shares;
    bool public revertOnDistribute;
    uint256 public distributeCalls;
    mapping(address => uint256) private _owed;

    constructor(address token_, address quote_, address[] memory recipients_) {
        _token = token_;
        _quote = quote_;
        _recipients = recipients_;
        uint256 len = recipients_.length;
        if (len > 0) {
            _shares = new uint256[](len);
            uint256 base = 10_000 / len;
            uint256 rem = 10_000 % len;
            for (uint256 i = 0; i < len; ++i) {
                _shares[i] = base + (i == 0 ? rem : 0);
            }
        }
    }

    receive() external payable {}

    function setRevertOnDistribute(bool shouldRevert) external {
        revertOnDistribute = shouldRevert;
    }

    function setOwed(address recipient, uint256 amount) external {
        _owed[recipient] = amount;
    }

    function setRecipients(address[] calldata recipients_) external {
        _recipients = recipients_;
    }

    function setShares(uint256[] calldata shares_) external {
        _shares = shares_;
    }

    function distribute() external returns (uint256 amount) {
        distributeCalls += 1;
        if (revertOnDistribute) revert DistributeReverted();
        return address(this).balance;
    }

    function owed(address recipient) external view returns (uint256) {
        return _owed[recipient];
    }

    function collect(address to, uint256 amount) external returns (uint256) {
        uint256 currentOwed = _owed[msg.sender];
        if (amount > currentOwed) revert InsufficientOwed();
        _owed[msg.sender] = currentOwed - amount;
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
        return amount;
    }

    function token() external view returns (address) {
        return _token;
    }

    function quote() external view returns (address) {
        return _quote;
    }

    function recipients() external view returns (address[] memory) {
        return _recipients;
    }

    function shares() external view returns (uint256[] memory) {
        return _shares;
    }
}
