// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {MockUsdc} from "./MockUsdc.sol";

/// Takes the burn like Circle's TokenMessengerV2 does and records what it was told.
contract MockTokenMessenger {
    error FeeTooHigh();

    event Burn(
        uint256 amount,
        address depositor,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes hookData
    );

    function depositForBurnWithHook(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external {
        if (maxFee >= amount) revert FeeTooHigh();
        // The burn takes the tokens from the caller, as the real one does.
        MockUsdc(burnToken).transferFrom(msg.sender, address(this), amount);
        emit Burn(amount, msg.sender, destinationDomain, mintRecipient, burnToken, destinationCaller, maxFee, minFinalityThreshold, hookData);
    }
}
