// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {ITokenMessengerV2} from "./ITokenMessengerV2.sol";
import {IUsdc} from "./IUsdc.sol";

/// @title Deposit
/// @author Inflowtrace
/// @notice One customer's deposit address. It can only burn, and only when its factory says so.
contract Deposit {
    /// @dev Circle's finality threshold for a fast transfer.
    uint32 private constant _FAST_FINALITY = 1000;

    address private immutable _FACTORY;

    error NotFactory();
    error ApprovalFailed();

    constructor() {
        _FACTORY = msg.sender;
    }

    /// @notice Burns USDC held here through CCTP. Only the factory may call it.
    /// @param usdc The USDC contract.
    /// @param messenger Circle's TokenMessengerV2.
    /// @param destinationDomain The CCTP domain that mints.
    /// @param recipient Both mintRecipient and destinationCaller.
    /// @param amount The USDC to burn.
    /// @param maxFee The most Circle may take.
    /// @param hookData The customer id the receiver reads.
    function burn(
        IUsdc usdc,
        ITokenMessengerV2 messenger,
        uint32 destinationDomain,
        bytes32 recipient,
        uint256 amount,
        uint256 maxFee,
        bytes calldata hookData
    ) external {
        if (msg.sender != _FACTORY) revert NotFactory();
        if (!usdc.approve(address(messenger), amount)) revert ApprovalFailed();
        messenger.depositForBurnWithHook({
            amount: amount,
            destinationDomain: destinationDomain,
            mintRecipient: recipient,
            burnToken: address(usdc),
            destinationCaller: recipient,
            maxFee: maxFee,
            minFinalityThreshold: _FAST_FINALITY,
            hookData: hookData
        });
    }
}
