// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @title IUsdc
/// @author Inflowtrace
/// @notice The two USDC calls the deposit path uses.
interface IUsdc {
    /// @notice Lets a spender take USDC from the caller.
    /// @param spender The address allowed to take it.
    /// @param amount The most it may take.
    /// @return Whether the approval was recorded.
    function approve(address spender, uint256 amount) external returns (bool);

    /// @notice The USDC held by an account.
    /// @param account The holder.
    /// @return The balance in USDC base units.
    function balanceOf(address account) external view returns (uint256);
}
