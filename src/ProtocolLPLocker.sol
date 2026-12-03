// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ProtocolLPLocker (MOPSY v2)
/// @notice Permanent custody of every launch's LP position (v4 PositionManager ERC-721). The LP fees those
/// positions earn belong to the protocol. There is no withdraw, transfer, approve, unlock or upgrade path: the only
/// PositionManager call this contract can make is a zero-liquidity decrease + TAKE_PAIR, which settles accrued swap
/// fees and cannot touch principal. No onERC721Received: stray safeTransferFrom calls bounce.
///
/// Roles, kept apart:
/// - `collector` (the Admin Wallet) is the only address that can trigger a collection;
/// - `feeRecipient` (the Recipient Wallet) receives every collected token, never the caller;
/// - the owner (the Owner Safe, two-step ownership) can only replace either of them. Nobody can touch principal.
contract ProtocolLPLocker is Ownable2Step {
    IPositionManager public immutable positionManager;
    address public immutable factory;

    address public collector;
    address public feeRecipient;
    /// tokenId => liquidity at lock time (0 = not a locked position). Live liquidity can never be lower.
    mapping(uint256 => uint128) public lockedLiquidity;

    event PositionLocked(uint256 indexed tokenId, uint128 liquidity);
    event FeesCollected(uint256 indexed tokenId, address indexed recipient, address indexed collector);
    event CollectorSet(address indexed previous, address indexed next);
    event FeeRecipientSet(address indexed previous, address indexed next);

    error OnlyFactory();
    error OnlyCollector();
    error NotHeld();
    error AlreadyLocked();
    error UnknownPosition();
    error BadAddress();
    error NoPositions();
    error RenounceDisabled();

    constructor(IPositionManager positionManager_, address owner_, address collector_, address feeRecipient_)
        Ownable(owner_)
    {
        positionManager = positionManager_;
        factory = msg.sender;
        _setCollector(collector_);
        _setFeeRecipient(feeRecipient_);
    }

    /// Called by the factory in the launch transaction, right after it minted the position to this contract.
    function register(uint256 tokenId) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (IERC721(address(positionManager)).ownerOf(tokenId) != address(this)) revert NotHeld();
        if (lockedLiquidity[tokenId] != 0) revert AlreadyLocked();
        uint128 liq = positionManager.getPositionLiquidity(tokenId);
        if (liq == 0) revert UnknownPosition();
        lockedLiquidity[tokenId] = liq;
        emit PositionLocked(tokenId, liq);
    }

    /// @notice Collect the accrued LP fees of `tokenIds` (both currencies) to the fee recipient. Admin Wallet only.
    /// One PositionManager call: a zero-liquidity DECREASE + TAKE_PAIR per position. Principal cannot move.
    function collectFees(uint256[] calldata tokenIds) external {
        if (msg.sender != collector) revert OnlyCollector();
        uint256 n = tokenIds.length;
        if (n == 0) revert NoPositions();
        address to = feeRecipient;
        bytes memory actions = new bytes(2 * n);
        bytes[] memory params = new bytes[](2 * n);
        for (uint256 i; i < n; ++i) {
            uint256 id = tokenIds[i];
            if (lockedLiquidity[id] == 0) revert UnknownPosition();
            (PoolKey memory key,) = positionManager.getPoolAndPositionInfo(id);
            actions[2 * i] = bytes1(uint8(Actions.DECREASE_LIQUIDITY));
            actions[2 * i + 1] = bytes1(uint8(Actions.TAKE_PAIR));
            params[2 * i] = abi.encode(id, uint256(0), uint128(0), uint128(0), bytes(""));
            params[2 * i + 1] = abi.encode(key.currency0, key.currency1, to);
        }
        positionManager.modifyLiquidities(abi.encode(actions, params), block.timestamp);
        for (uint256 i; i < n; ++i) {
            emit FeesCollected(tokenIds[i], to, msg.sender);
        }
    }

    // ───────────────────────── owner: rotate roles only ─────────────────────────

    function setCollector(address next) external onlyOwner {
        _setCollector(next);
    }

    function setFeeRecipient(address next) external onlyOwner {
        _setFeeRecipient(next);
    }

    /// Without an owner the roles could never be rotated again; renouncing is refused.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function _setCollector(address next) private {
        if (!_usable(next)) revert BadAddress();
        emit CollectorSet(collector, next);
        collector = next;
    }

    function _setFeeRecipient(address next) private {
        if (!_usable(next)) revert BadAddress();
        emit FeeRecipientSet(feeRecipient, next);
        feeRecipient = next;
    }

    /// Fees sent to infrastructure would be stranded (or, for the PoolManager, claimable by anyone).
    function _usable(address a) private view returns (bool) {
        return a != address(0) && a != address(this) && a != factory && a != address(positionManager)
            && a != address(positionManager.poolManager());
    }
}
