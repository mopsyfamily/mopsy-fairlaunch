// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title ProtocolFeeVault (MOPSY, mopsy.family)
/// @notice Receives MOPSY's protocol fees from FairLaunchHook.sweepProtocol and forwards them, permissionlessly, to
/// one fixed treasury Safe. No owner, no setters, no upgrade path, no other destination: anything it holds can only
/// ever go to `treasury`.
/// Public accounting: `totalForwarded(token)` plus the vault's current balance is everything it ever received;
/// every forward emits the running total. The hook's ProtocolFeesSwept and FeeTaken events give the per-swap side.
contract ProtocolFeeVault {
    using SafeERC20 for IERC20;

    /// The protocol's revenue asset.
    IERC20 public immutable whype;
    /// The MOPSY treasury Safe. Fixed at deployment.
    address public immutable treasury;

    /// token => everything this vault has forwarded to the treasury.
    mapping(IERC20 => uint256) public totalForwarded;

    event Forwarded(IERC20 indexed token, uint256 amount, uint256 totalForwarded);

    error ZeroAddress();

    constructor(IERC20 whype_, address treasury_) {
        if (address(whype_).code.length == 0 || treasury_ == address(0) || treasury_ == address(this)) {
            revert ZeroAddress();
        }
        whype = whype_;
        treasury = treasury_;
    }

    /// @notice Anyone may call: send the vault's whole WHYPE balance to the treasury.
    function forward() external returns (uint256) {
        return forwardToken(whype);
    }

    /// @notice Anyone may call: send the vault's whole balance of `token` to the treasury (WHYPE, or anything sent here
    /// by mistake: it can only ever reach the treasury).
    function forwardToken(IERC20 token) public returns (uint256 amount) {
        amount = token.balanceOf(address(this));
        if (amount == 0) return 0;
        uint256 total = totalForwarded[token] + amount;
        totalForwarded[token] = total;
        token.safeTransfer(treasury, amount);
        emit Forwarded(token, amount, total);
    }

    /// Everything the vault has ever received in `token`: forwarded plus still held.
    function totalReceived(IERC20 token) external view returns (uint256) {
        return totalForwarded[token] + token.balanceOf(address(this));
    }
}
