// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title PermanentLPLocker (SOREYA, soreya.family)
/// @notice Permanent custody of launch LP positions (v4 PositionManager ERC-721s). There is no withdraw, transfer,
/// approve, unlock, owner or upgrade path: the only PositionManager call this contract can make is a
/// zero-liquidity decrease + TAKE_PAIR, which settles accrued swap fees and cannot touch principal.
/// No onERC721Received: stray safeTransferFrom calls bounce instead of being stranded.
/// Pattern adapted from CamelV4Locker (fee collection only), with withdrawal removed entirely.
contract PermanentLPLocker {
    IPositionManager public immutable positionManager;
    address public immutable factory;

    /// tokenId => recipient of that position's LP fees, set once at launch.
    mapping(uint256 => address) public feeRecipient;
    /// tokenId => liquidity at lock time. Live liquidity can never be lower.
    mapping(uint256 => uint128) public lockedLiquidity;

    event PositionLocked(uint256 indexed tokenId, address indexed feeRecipient, uint128 liquidity);
    event FeesCollected(uint256 indexed tokenId, address indexed feeRecipient);

    error OnlyFactory();
    error NotHeld();
    error AlreadyLocked();
    error UnknownPosition();

    constructor(IPositionManager positionManager_) {
        positionManager = positionManager_;
        factory = msg.sender;
    }

    function register(uint256 tokenId, address recipient) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (IERC721(address(positionManager)).ownerOf(tokenId) != address(this)) revert NotHeld();
        if (feeRecipient[tokenId] != address(0)) revert AlreadyLocked();
        uint128 liq = positionManager.getPositionLiquidity(tokenId);
        feeRecipient[tokenId] = recipient;
        lockedLiquidity[tokenId] = liq;
        emit PositionLocked(tokenId, recipient, liq);
    }

    /// @notice Anyone may trigger; fees always go to the position's fixed recipient.
    function collectFees(uint256 tokenId) external {
        address to = feeRecipient[tokenId];
        if (to == address(0)) revert UnknownPosition();
        (PoolKey memory key,) = positionManager.getPoolAndPositionInfo(tokenId);
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, uint256(0), uint128(0), uint128(0), bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1, to);
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR)), params),
            block.timestamp
        );
        emit FeesCollected(tokenId, to);
    }
}
