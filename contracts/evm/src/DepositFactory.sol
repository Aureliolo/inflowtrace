// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Deposit} from "./Deposit.sol";
import {ITokenMessengerV2} from "./ITokenMessengerV2.sol";
import {IUsdc} from "./IUsdc.sol";

/// @title DepositFactory
/// @author Inflowtrace
/// @notice Gives each customer id a deposit address on this chain. USDC sent there is burned through CCTP
/// to one fixed Stellar receiver under that id, and nothing else can move it.
contract DepositFactory {
    /// @notice The ceiling on the fee limit, the same one the guard applies to a fast transfer, in basis points.
    uint256 public constant MAX_FEE_BPS_CAP = 10;
    uint256 private constant _BPS = 10_000;

    /// @notice The init code hash of Deposit, which the off-chain address computation needs.
    bytes32 public immutable DEPOSIT_INIT_CODE_HASH;
    IUsdc private immutable _USDC;
    ITokenMessengerV2 private immutable _MESSENGER;
    uint32 private immutable _DESTINATION_DOMAIN;
    /// @dev The receiver contract on Stellar, as both mintRecipient and destinationCaller.
    bytes32 private immutable _RECEIVER;
    uint256 private immutable _MAX_FEE_BPS;
    uint256 private immutable _MIN_AMOUNT;

    error FeeAboveCap(uint256 maxFeeBps);
    error ZeroSetting();
    error BelowMinimum(uint256 balance);

    /// @notice Fixes every setting for good.
    /// @param usdc The USDC contract.
    /// @param messenger Circle's TokenMessengerV2.
    /// @param destinationDomain The CCTP domain that mints, 27 for Stellar.
    /// @param receiver The receiver contract on Stellar as bytes32.
    /// @param maxFeeBps The fee limit of each burn in basis points, at most MAX_FEE_BPS_CAP.
    /// @param minAmount The smallest balance a sweep burns, so a dust sweep cannot make a stray.
    constructor(
        IUsdc usdc,
        ITokenMessengerV2 messenger,
        uint32 destinationDomain,
        bytes32 receiver,
        uint256 maxFeeBps,
        uint256 minAmount
    ) {
        bool unset = address(usdc) == address(0) || address(messenger) == address(0);
        if (unset || receiver == bytes32(0) || minAmount == 0) revert ZeroSetting();
        if (maxFeeBps > MAX_FEE_BPS_CAP) revert FeeAboveCap(maxFeeBps);
        _USDC = usdc;
        _MESSENGER = messenger;
        _DESTINATION_DOMAIN = destinationDomain;
        _RECEIVER = receiver;
        _MAX_FEE_BPS = maxFeeBps;
        _MIN_AMOUNT = minAmount;
        DEPOSIT_INIT_CODE_HASH = keccak256(type(Deposit).creationCode);
    }

    /// @notice Burns the whole USDC balance of the customer's deposit address. Anyone may call it.
    /// @param customerId The customer whose deposit address is swept.
    /// @return amount The USDC burned.
    function sweep(uint64 customerId) external returns (uint256 amount) {
        address deposit = addressOf(customerId);
        if (deposit.code.length == 0) new Deposit{salt: bytes32(uint256(customerId))}();
        amount = _USDC.balanceOf(deposit);
        if (amount < _MIN_AMOUNT) revert BelowMinimum(amount);
        // The 8-byte big-endian id is the hook data the receiver reads.
        Deposit(deposit).burn({
            usdc: _USDC,
            messenger: _MESSENGER,
            destinationDomain: _DESTINATION_DOMAIN,
            recipient: _RECEIVER,
            amount: amount,
            maxFee: (amount * _MAX_FEE_BPS) / _BPS,
            hookData: abi.encodePacked(customerId)
        });
    }

    /// @notice The deposit address of a customer, known before the contract exists.
    /// @param customerId The customer.
    /// @return The CREATE2 address of the customer's Deposit.
    function addressOf(uint64 customerId) public view returns (address) {
        bytes32 digest = keccak256(
            abi.encodePacked(bytes1(0xff), address(this), bytes32(uint256(customerId)), DEPOSIT_INIT_CODE_HASH)
        );
        return address(uint160(uint256(digest)));
    }
}
