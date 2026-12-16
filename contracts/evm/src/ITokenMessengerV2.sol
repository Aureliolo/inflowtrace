// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @title ITokenMessengerV2
/// @author Inflowtrace
/// @notice Circle CCTP V2 burn call. Signature: https://developers.circle.com/cctp/references/contract-interfaces
/// Addresses: https://developers.circle.com/cctp/references/contract-addresses
/// (Ethereum Sepolia TokenMessengerV2 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA, domain 0).
interface ITokenMessengerV2 {
    /// @notice Burns USDC here and mints it on another chain, then runs the hook there.
    /// @param amount The USDC to burn, taken from the caller.
    /// @param destinationDomain The CCTP domain that mints.
    /// @param mintRecipient Who receives the mint.
    /// @param burnToken The USDC contract.
    /// @param destinationCaller The only address allowed to complete the mint.
    /// @param maxFee The most Circle may take from the minted amount.
    /// @param minFinalityThreshold 1000 asks for a fast transfer.
    /// @param hookData Bytes handed to the receiver with the mint.
    function depositForBurnWithHook(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external;
}
