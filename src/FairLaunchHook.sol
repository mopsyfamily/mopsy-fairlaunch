// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {
    BeforeSwapDelta,
    BeforeSwapDeltaLibrary,
    toBeforeSwapDelta
} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LaunchToken} from "./LaunchToken.sol";

/// The social fee vault, credited for each payout to a GitHub or X recipient (MOPSY v2).
interface ISocialFeeCredit {
    function credit(PoolId poolId, uint256 amount) external;
}

/// The factory names the bonding-curve contract (Dual Launch): the only caller of chargeCurveFee.
interface IBondingSource {
    function bonding() external view returns (address);
}

/// @title FairLaunchHook (MOPSY, mopsy.family)
/// @notice Uniswap v4 hook for launch pools. Charges a buy fee and a sell fee, always in WHYPE (the only quote
/// asset it accepts), each fixed per pool at launch to one of the tiers 1%, 2%, 3% or 5% of the trader's gross
/// quote. Fees are held as PoolManager ERC-6909 claims (no reserve dependency mid-swap). Fees are charged only on
/// executed amounts: when the quote is the specified side (exact-in buy, exact-out sell) the swap must fill
/// completely or it reverts; when the quote is the unspecified side the fee is computed from the executed delta, so
/// partial fills pay pro rata.
/// Every fee is split: PROTOCOL_FEE_BPS (0.4% of the gross quote, whatever the tier) to the immutable
/// ProtocolFeeVault, which forwards only to the MOPSY treasury Safe. The rest (the creator side) goes to at most two
/// of three destinations, fixed per launch: holder rewards (`rewardBps`, streamed by LaunchToken.notifyReward), the
/// recipient wallet (`shareRecipient`, `shareBps`), and the creator wallet (`feeRecipient`, the exact remainder).
/// Either one takes 100%, or two split it; three at once is refused, so nothing is left for a third. Rounding is
/// floor per part, the remainder to the creator wallet, except holders + recipient (no creator part), where the
/// recipient takes the remainder. A holder part the token refuses (no eligible holders yet, e.g. the creator's launch
/// buy) goes to the creator wallet. The recipient may be a wallet or, in MOPSY v2, a GitHub or X account: then the
/// recipient is the SocialFeeVault, credited for the pool on every payout. The Uniswap LP fee (1%,
/// FairLaunchFactory.LP_FEE) is separate and charged by the pool; the locked positions' LP fees belong to the
/// protocol (ProtocolLPLocker).
/// `distribute` and `sweepProtocol` (both permissionless) only move already-allocated quote out of the PoolManager.
/// Only the factory can register and initialize pools with this hook. No owner, no setters, no upgrade path.
/// The hook never touches liquidity (no liquidity callbacks), so it cannot affect LP principal.
/// Dual Launch: a bonding launch trades on the BondingCurve contract until it graduates into its pool. Its pool is
/// registered here at launch, and each curve trade's fee is handed in through `chargeCurveFee` and booked exactly like
/// a pool swap's fee, so distribution, holder rewards, GitHub credits and the protocol sweep work the same.
contract FairLaunchHook is IHooks, IUnlockCallback {
    using PoolIdLibrary for PoolKey;
    using SafeCast for uint256;
    using SafeERC20 for IERC20;

    uint16 public constant MAX_FEE_BPS = 500;
    /// Protocol share of every fee, in bps of the gross quote: 0.4%, inside the creator's tier, never on top.
    uint16 public constant PROTOCOL_FEE_BPS = 40;
    uint16 private constant BPS = 10_000;

    IPoolManager public immutable poolManager;
    address public immutable factory;
    /// The only quote asset: protocol revenue is always WHYPE.
    address public immutable whype;
    /// Receives all protocol fees: the ProtocolFeeVault, which can only forward them to the treasury Safe. Fixed at
    /// deployment; nothing can change it.
    address public immutable protocolVault;

    struct PoolConfig {
        address launchToken;
        Currency quote;
        bool quoteIs0;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        uint16 rewardBps;
        uint16 shareBps; // share recipient's part of the creator side; 0 = none (same slot as the fees: no extra read)
        address feeRecipient;
        address shareRecipient; // zero exactly when shareBps is 0
        bool shareSocial; // shareRecipient is the SocialFeeVault: credit it per payout (same slot: no extra read)
    }

    /// A pool's undistributed creator-side fees and the part of them credited to holders, in one storage slot.
    struct Pending {
        uint128 fees;
        uint128 holders;
    }

    mapping(PoolId => PoolConfig) private _configs;
    mapping(PoolId => Pending) private _pending;
    /// Part of a pool's pending fees owed to its share recipient (only written for launches that have one).
    mapping(PoolId => uint256) public pendingShareFees;
    mapping(address => PoolId) public poolOf; // launch token => its pool
    /// Protocol fees from every pool, not yet swept to the protocol vault (WHYPE ERC-6909 claims).
    /// Payouts leave 1 wei in this slot and in each pool's Pending (backed by a real claim, never paid out), so the
    /// next fee-paying swap updates a non-zero slot: its gas does not jump by ~17k per reset after a wallet estimated
    /// it, which anyone could otherwise trigger with a sweep or a distribute just before other people's swaps.
    uint256 public pendingProtocol;

    event PoolRegistered(
        PoolId indexed id,
        address indexed launchToken,
        address quote,
        uint16 buyFeeBps,
        uint16 sellFeeBps,
        uint16 rewardBps,
        uint16 shareBps,
        address feeRecipient,
        address shareRecipient
    );
    /// `amount` is the whole fee the trader paid; `protocolFee` is the protocol's part of it.
    event FeeTaken(PoolId indexed id, bool isBuy, uint256 amount, uint256 protocolFee);
    event FeesDistributed(PoolId indexed id, uint256 toRecipient, uint256 toHolders, uint256 toShare);
    event ProtocolFeesSwept(uint256 amount);

    error OnlyFactory();
    error OnlyPoolManager();
    error BadFeeTier();
    error InvalidConfig();
    error AlreadyRegistered();
    error NotRegistered();
    error HookNotImplemented();
    error PartialFill();
    error OnlyBonding();

    constructor(IPoolManager poolManager_, address factory_, address whype_, address protocolVault_) {
        if (whype_.code.length == 0) revert InvalidConfig();
        if (
            protocolVault_ == address(0) || protocolVault_ == address(poolManager_) || protocolVault_ == factory_
                || protocolVault_ == address(this)
        ) revert InvalidConfig();
        poolManager = poolManager_;
        factory = factory_;
        whype = whype_;
        protocolVault = protocolVault_;
        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory p) {
        p.beforeInitialize = true;
        p.beforeSwap = true;
        p.afterSwap = true;
        p.beforeSwapReturnDelta = true;
        p.afterSwapReturnDelta = true;
    }

    function getConfig(PoolId id) external view returns (PoolConfig memory) {
        return _configs[id];
    }

    /// Quote-asset fees collected for a pool's creator side and not yet distributed (held as ERC-6909 claims).
    function pendingFees(PoolId id) external view returns (uint256) {
        return _pending[id].fees;
    }

    /// Part of pendingFees already credited to holders; owed to the launch token contract.
    function pendingHolderFees(PoolId id) external view returns (uint256) {
        return _pending[id].holders;
    }

    // ───────────────────────── factory ─────────────────────────

    function register(PoolKey calldata key, PoolConfig calldata cfg) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (!isFeeTier(cfg.buyFeeBps) || !isFeeTier(cfg.sellFeeBps)) revert BadFeeTier();
        uint256 split = uint256(cfg.rewardBps) + cfg.shareBps;
        if (
            split > BPS || (cfg.rewardBps != 0 && cfg.shareBps != 0 && split != BPS) || cfg.feeRecipient == address(0)
                || cfg.launchToken == address(0) || (cfg.shareBps == 0) != (cfg.shareRecipient == address(0))
                || cfg.shareRecipient == cfg.feeRecipient || (cfg.shareSocial && cfg.shareBps == 0)
        ) revert InvalidConfig();
        if (Currency.unwrap(cfg.quote) != whype) revert InvalidConfig();
        if (address(key.hooks) != address(this)) revert InvalidConfig();
        Currency launch = Currency.wrap(cfg.launchToken);
        if (cfg.quoteIs0
                ? !(key.currency0 == cfg.quote && key.currency1 == launch)
                : !(key.currency1 == cfg.quote && key.currency0 == launch)) {
            revert InvalidConfig();
        }
        PoolId id = key.toId();
        if (_configs[id].launchToken != address(0)) revert AlreadyRegistered();
        _configs[id] = cfg;
        poolOf[cfg.launchToken] = id;
        emit PoolRegistered(
            id,
            cfg.launchToken,
            Currency.unwrap(cfg.quote),
            cfg.buyFeeBps,
            cfg.sellFeeBps,
            cfg.rewardBps,
            cfg.shareBps,
            cfg.feeRecipient,
            cfg.shareRecipient
        );
    }

    /// The fee tiers a launch may pick per side: 1%, 2%, 3% or 5%. Each holds the 0.4% protocol fee.
    function isFeeTier(uint16 bps) public pure returns (bool) {
        return bps == 100 || bps == 200 || bps == 300 || bps == MAX_FEE_BPS;
    }

    // ───────────────────────── hook callbacks ─────────────────────────

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        _;
    }

    function beforeInitialize(address sender, PoolKey calldata key, uint160)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != factory) revert OnlyFactory();
        if (_configs[key.toId()].launchToken == address(0)) revert NotRegistered();
        return IHooks.beforeInitialize.selector;
    }

    /// Fee when the quote asset is the specified currency (exact-in buy, exact-out sell):
    /// the swap amount is adjusted by the fee and the hook keeps it as claims.
    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        PoolId id = key.toId();
        PoolConfig storage c = _configs[id];
        bool specifiedIs0 = (params.amountSpecified < 0) == params.zeroForOne;
        if (specifiedIs0 != c.quoteIs0) return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        uint256 amount = params.amountSpecified < 0 ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        uint256 fee = _take(id, c, key, params.zeroForOne, amount, params.amountSpecified > 0);
        return (IHooks.beforeSwap.selector, toBeforeSwapDelta(fee.toInt128(), 0), 0);
    }

    /// Fee when the quote asset is the unspecified currency (exact-in sell, exact-out buy), from the executed delta.
    /// When the quote was specified, checks the swap executed exactly the fee-adjusted amount (no partial fill).
    /// `delta` is the raw pool delta, before hook deltas are applied.
    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        PoolId id = key.toId();
        PoolConfig storage c = _configs[id];
        bool specifiedIs0 = (params.amountSpecified < 0) == params.zeroForOne;
        if (specifiedIs0 == c.quoteIs0) {
            uint256 abs =
                params.amountSpecified < 0 ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
            uint256 charged = _fee(c, params.zeroForOne, abs, params.amountSpecified > 0);
            int128 executed = specifiedIs0 ? delta.amount0() : delta.amount1();
            // exact-in: executed = amountSpecified + fee (< 0); exact-out: executed = amountSpecified + fee (> 0).
            if (charged != 0 && int256(executed) != params.amountSpecified + int256(charged)) revert PartialFill();
            return (IHooks.afterSwap.selector, 0);
        }
        int128 q = c.quoteIs0 ? delta.amount0() : delta.amount1();
        uint256 amount = q < 0 ? uint256(uint128(-q)) : uint256(uint128(q));
        uint256 fee = _take(id, c, key, params.zeroForOne, amount, params.amountSpecified > 0);
        return (IHooks.afterSwap.selector, fee.toInt128());
    }

    function _take(
        PoolId id,
        PoolConfig storage c,
        PoolKey calldata key,
        bool zeroForOne,
        uint256 amount,
        bool exactOut
    ) private returns (uint256 fee) {
        fee = _fee(c, zeroForOne, amount, exactOut);
        if (fee == 0) return 0;
        Currency quote = c.quoteIs0 ? key.currency0 : key.currency1;
        poolManager.mint(address(this), quote.toId(), fee);
        _account(id, c, fee, zeroForOne == c.quoteIs0);
    }

    /// Books a fee already held as this hook's WHYPE claims: the protocol part, the creator side, holders and the
    /// share recipient. Shared by pool swaps (_take) and bonding-curve trades (chargeCurveFee).
    function _account(PoolId id, PoolConfig storage c, uint256 fee, bool isBuy) private {
        // The holder share is streamed by the token over time (LaunchToken.REWARD_DURATION), so balances borrowed
        // for this transaction, from the PoolManager or anywhere else, earn nothing from it. Holders are credited
        // on every route, including multi-hop and pay-first ones.
        // Protocol part: 0.4% of the gross quote whatever the tier, taken as the same fraction of the fee so it works
        // for exact-out (grossed-up) fees too and can never exceed it. Rounds down; the wei goes to the creator side.
        uint256 protocol = fee * PROTOCOL_FEE_BPS / (isBuy ? c.buyFeeBps : c.sellFeeBps);
        pendingProtocol += protocol;
        uint256 creatorSide = fee - protocol;
        Pending memory pend = _pending[id];
        pend.fees += creatorSide.toUint128();
        uint256 toHolders = creatorSide * c.rewardBps / BPS;
        if (c.shareBps != 0) {
            // Holders + recipient (no creator part): the recipient takes the exact remainder, so the creator wallet
            // gets nothing it wasn't configured for (refused holder parts aside).
            pendingShareFees[id] += c.rewardBps != 0 ? creatorSide - toHolders : creatorSide * c.shareBps / BPS;
        }
        // Refused (too little eligible supply) -> fee recipient, never the protocol.
        if (toHolders != 0 && LaunchToken(c.launchToken).notifyReward(toHolders)) {
            pend.holders += toHolders.toUint128();
        }
        _pending[id] = pend;
        emit FeeTaken(id, isBuy, fee, protocol);
    }

    /// @notice Dual Launch: a bonding-curve trade's fee, `fee` WHYPE taken from the bonding contract (the only allowed
    /// caller) and booked for the launch's pool exactly like a pool swap's fee. Before graduation the pool exists only
    /// as a registered key, so the fee is turned into this hook's WHYPE claims, the same form `distribute` and
    /// `sweepProtocol` pay out from.
    function chargeCurveFee(PoolId id, uint256 fee, bool isBuy) external {
        if (msg.sender != IBondingSource(factory).bonding()) revert OnlyBonding();
        PoolConfig storage c = _configs[id];
        if (c.launchToken == address(0)) revert NotRegistered();
        if (fee == 0) return;
        IERC20(whype).safeTransferFrom(msg.sender, address(this), fee);
        poolManager.unlock(abi.encode(Currency.wrap(whype), fee, address(0))); // to = 0: deposit as claims
        _account(id, c, fee, isBuy);
    }

    /// The fee is always `bps` of the trader's gross quote amount. Exact-in amounts (and exact-in sell output) are
    /// already gross; exact-out amounts are net of the fee (sell output received, buy input reaching the pool), so
    /// they are grossed up: fee = net * bps / (1 - bps).
    function _fee(PoolConfig storage c, bool zeroForOne, uint256 amount, bool exactOut) private view returns (uint256) {
        uint256 bps = _bps(c, zeroForOne);
        return exactOut ? amount * bps / (BPS - bps) : amount * bps / BPS;
    }

    /// Buy = quote in; zeroForOne sends currency0 in.
    function _bps(PoolConfig storage c, bool zeroForOne) private view returns (uint256) {
        return zeroForOne == c.quoteIs0 ? c.buyFeeBps : c.sellFeeBps;
    }

    // ───────────────────────── distribution ─────────────────────────

    /// @notice Same as distribute, looked up by launch token (used by LaunchToken.claimRewards).
    function distributeToken(address token) external {
        distribute(poolOf[token]);
    }

    /// @notice Permissionless: pay out a pool's collected trading fees: holders (to the token), share recipient and
    /// fee recipient, each exactly its part.
    function distribute(PoolId id) public returns (uint256 toRecipient, uint256 toHolders, uint256 toShare) {
        PoolConfig memory c = _configs[id];
        if (c.launchToken == address(0)) revert NotRegistered();
        Pending memory pend = _pending[id];
        uint256 share = c.shareBps == 0 ? 0 : pendingShareFees[id];
        // Holders are paid in full (the token may owe every credited wei). 1 wei of the recipient's part, and of the
        // share recipient's, stays, so those slots never return to zero (see pendingProtocol).
        uint256 recipientPart = pend.fees - pend.holders - share;
        uint256 keepR = recipientPart > 0 ? 1 : 0;
        uint256 keepS = share > 0 ? 1 : 0;
        toHolders = pend.holders;
        toRecipient = recipientPart - keepR;
        toShare = share - keepS;
        uint256 amount = toRecipient + toHolders + toShare;
        if (amount == 0) return (0, 0, 0);
        _pending[id] = Pending(uint128(keepR + keepS), 0);
        if (share != 0) pendingShareFees[id] = keepS;
        poolManager.unlock(abi.encode(c.quote, amount, address(this)));

        IERC20 q = IERC20(Currency.unwrap(c.quote));
        if (toRecipient != 0) q.safeTransfer(c.feeRecipient, toRecipient);
        if (toShare != 0) {
            q.safeTransfer(c.shareRecipient, toShare);
            if (c.shareSocial) ISocialFeeCredit(c.shareRecipient).credit(id, toShare);
        }
        if (toHolders != 0) q.safeTransfer(c.launchToken, toHolders);
        emit FeesDistributed(id, toRecipient, toHolders, toShare);
    }

    /// @notice Permissionless: pay the collected protocol fees, in WHYPE, to the protocol vault (all but the 1 wei that keeps
    /// the slot warm).
    function sweepProtocol() external returns (uint256 amount) {
        uint256 pending = pendingProtocol;
        if (pending <= 1) return 0;
        amount = pending - 1;
        pendingProtocol = 1;
        poolManager.unlock(abi.encode(Currency.wrap(whype), amount, protocolVault));
        emit ProtocolFeesSwept(amount);
    }

    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (Currency quote, uint256 amount, address to) = abi.decode(data, (Currency, uint256, address));
        if (to == address(0)) {
            // A bonding-curve fee: settle the WHYPE this hook holds into the PoolManager as this hook's claims.
            poolManager.sync(quote);
            IERC20(Currency.unwrap(quote)).safeTransfer(address(poolManager), amount);
            poolManager.settle();
            poolManager.mint(address(this), quote.toId(), amount);
            return "";
        }
        poolManager.burn(address(this), quote.toId(), amount);
        poolManager.take(quote, to, amount);
        return "";
    }

    // ───────────────────────── unused callbacks ─────────────────────────

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }
}
