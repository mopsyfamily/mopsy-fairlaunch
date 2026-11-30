// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {SafeCast} from "@uniswap/v4-core/src/libraries/SafeCast.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";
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

/// @title FairLaunchHook (MOPSY, mopsy.family)
/// @notice Uniswap v4 hook for launch pools. Charges a buy fee and a sell fee, always in the quote asset,
/// each fixed per pool at launch and capped by the immutable MAX_FEE_BPS (5%). Fees are held as PoolManager
/// ERC-6909 claims (no reserve dependency mid-swap). Fees are charged only on executed amounts: when the quote is
/// the specified side (exact-in buy, exact-out sell) the swap must fill completely or it reverts; when the quote is
/// the unspecified side the fee is computed from the executed delta, so partial fills pay pro rata.
/// The holder share (`rewardBps`) is credited to holders inside the swap, before the trader's own balance changes,
/// so nobody can join just before a lump-sum payout. It is credited only when the PoolManager has no open deltas
/// (no flash-borrowed reserves); otherwise it goes to the fee recipient. Every mode charges bps of the gross quote. `distribute` (permissionless) only moves the already-allocated
/// quote out of the PoolManager: holder share to the token contract, the rest to the launch's fee recipient.
/// Only the factory can register and initialize pools with this hook. No owner, no setters, no upgrade path.
/// The hook never touches liquidity (no liquidity callbacks), so it cannot affect LP principal.
contract FairLaunchHook is IHooks, IUnlockCallback {
    using PoolIdLibrary for PoolKey;
    using SafeCast for uint256;
    using TransientStateLibrary for IPoolManager;
    using SafeERC20 for IERC20;

    uint16 public constant MAX_FEE_BPS = 500;
    uint16 private constant BPS = 10_000;

    IPoolManager public immutable poolManager;
    address public immutable factory;

    struct PoolConfig {
        address launchToken;
        Currency quote;
        bool quoteIs0;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        uint16 rewardBps;
        address feeRecipient;
    }

    mapping(PoolId => PoolConfig) private _configs;
    /// Quote-asset fees collected per pool and not yet distributed (held as ERC-6909 claims).
    mapping(PoolId => uint256) public pendingFees;
    /// Part of pendingFees already credited to holders; owed to the launch token contract.
    mapping(PoolId => uint256) public pendingHolderFees;
    mapping(address => PoolId) public poolOf; // launch token => its pool

    event PoolRegistered(
        PoolId indexed id,
        address indexed launchToken,
        address quote,
        uint16 buyFeeBps,
        uint16 sellFeeBps,
        uint16 rewardBps,
        address feeRecipient
    );
    event FeeTaken(PoolId indexed id, bool isBuy, uint256 amount);
    event FeesDistributed(PoolId indexed id, uint256 toRecipient, uint256 toHolders);

    error OnlyFactory();
    error OnlyPoolManager();
    error FeeTooHigh();
    error InvalidConfig();
    error AlreadyRegistered();
    error NotRegistered();
    error HookNotImplemented();
    error PartialFill();

    constructor(IPoolManager poolManager_, address factory_) {
        poolManager = poolManager_;
        factory = factory_;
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

    // ───────────────────────── factory ─────────────────────────

    function register(PoolKey calldata key, PoolConfig calldata cfg) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (cfg.buyFeeBps > MAX_FEE_BPS || cfg.sellFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        if (cfg.rewardBps > BPS || cfg.feeRecipient == address(0) || cfg.launchToken == address(0)) {
            revert InvalidConfig();
        }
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
            cfg.feeRecipient
        );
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
        // Holder credit is pro rata to balances at this moment. Inside an unlock the PoolManager's reserves (excluded
        // from rewards) can be borrowed for free, inflating the caller's share of their own fee. Any such borrow is
        // an unsettled delta, so credit holders only when none is open; otherwise the share goes to the recipient.
        // Read before the mint below, which opens the hook's own delta.
        bool canCredit = poolManager.getNonzeroDeltaCount() == 0;
        Currency quote = c.quoteIs0 ? key.currency0 : key.currency1;
        poolManager.mint(address(this), quote.toId(), fee);
        pendingFees[id] += fee;
        uint256 toHolders = fee * c.rewardBps / BPS;
        // Credited now, before the trader's tokens move. Refused (too little eligible supply) -> fee recipient.
        if (toHolders != 0 && canCredit && LaunchToken(c.launchToken).notifyReward(toHolders)) {
            pendingHolderFees[id] += toHolders;
        }
        emit FeeTaken(id, zeroForOne == c.quoteIs0, fee);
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

    /// @notice Permissionless: pay out a pool's collected trading fees.
    function distribute(PoolId id) public returns (uint256 toRecipient, uint256 toHolders) {
        PoolConfig memory c = _configs[id];
        if (c.launchToken == address(0)) revert NotRegistered();
        uint256 amount = pendingFees[id];
        if (amount == 0) return (0, 0);
        toHolders = pendingHolderFees[id];
        toRecipient = amount - toHolders;
        pendingFees[id] = 0;
        pendingHolderFees[id] = 0;
        poolManager.unlock(abi.encode(c.quote, amount));

        IERC20 q = IERC20(Currency.unwrap(c.quote));
        if (toRecipient != 0) q.safeTransfer(c.feeRecipient, toRecipient);
        if (toHolders != 0) q.safeTransfer(c.launchToken, toHolders);
        emit FeesDistributed(id, toRecipient, toHolders);
    }

    function unlockCallback(bytes calldata data) external onlyPoolManager returns (bytes memory) {
        (Currency quote, uint256 amount) = abi.decode(data, (Currency, uint256));
        poolManager.burn(address(this), quote.toId(), amount);
        poolManager.take(quote, address(this), amount);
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
