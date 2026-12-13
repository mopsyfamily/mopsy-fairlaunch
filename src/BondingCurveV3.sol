// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BondingCurveMath as B} from "./BondingCurveMath.sol";

interface ICurveFeeSink {
    function chargeCurveFee(PoolId id, uint256 fee, bool isBuy) external;
}

interface IGraduationFactory {
    function graduateBonding(uint256 launchId, uint256 tokens, uint256 quote) external;
}

/// @title BondingCurveV3 (MOPSY V3 Dual Launch: TOKEN/MOPSY)
/// @notice BondingCurve (V2) with the quote asset an ERC-20 fixed at deployment (MOPSY) and no native-coin paths:
/// buys pull `amountIn` of the quote, sells pay the quote. Curve maths, reserve accounting, fees and graduation are
/// V2's, unchanged.
/// Holds every bonding launch's supply and trades it on its curve (BondingCurveMath) against the quote asset,
/// until the curve reaches its graduation point. The buy that reaches it
/// graduates the launch in the same transaction: the factory opens the MOPSY-hooked v4 pool at the curve's last price
/// with a full-range position locked forever in the ProtocolLPLocker.
/// - Fees: each trade pays the launch's own tier, handed to the hook at once (chargeCurveFee) and split exactly like a
///   pool swap's fee. This contract never holds fees, so the reserves are only ever the curve's.
/// - Reserves: per launch, the real quote held is q - q0 and the tokens held are the supply minus those sold. The pool
///   is sized from that accounting, never from balances, so donations change nothing.
/// - Graduation can't freeze trading: if it fails inside the buy (out of gas, for instance), the buy still settles,
///   the launch is marked pending, and anyone can finish it with `graduate`.
/// Nobody, the owner included, can move a launch's reserves: only trades and graduation do.
contract BondingCurveV3 is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant BPS = 10_000;
    uint8 public constant TRADING = 1;
    uint8 public constant PENDING = 2; // reached graduation; `graduate` finishes it
    uint8 public constant GRADUATED = 3;
    /// Gas the graduating buy must still have before it graduates (about 1M used on the fork), so a low gas limit
    /// reverts the buy instead of leaving the launch pending.
    uint256 public constant GRADUATION_GAS = 1_500_000;

    address public immutable factory;
    ICurveFeeSink public immutable hook;
    /// The quote asset of every V3 launch (MOPSY).
    address public immutable quoteAsset;

    struct Sale {
        B.Curve curve;
        uint256 q; // virtual quote reserve
        uint256 t; // virtual token reserve
        uint256 supply;
        uint256 launchId;
        PoolId poolId;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        uint8 state;
    }

    mapping(address token => Sale) private _sales;
    /// Real quote held for all launches' reserves: this contract's quote balance never falls below it.
    uint256 public totalReserves;

    event Opened(address indexed token, uint256 indexed launchId, uint256 supply, uint256 startMcap, B.Curve curve);
    event Trade(
        address indexed token,
        address indexed trader,
        bool isBuy,
        uint256 quote, // quote that moved the curve (used by a buy, paid out by a sell, before fees)
        uint256 tokens,
        uint256 fee,
        uint256 q,
        uint256 t
    );
    event GraduationPending(address indexed token, bytes reason);
    event Graduated(address indexed token, uint256 indexed launchId, uint256 tokens, uint256 quote);

    error OnlyFactory();
    error OnlySelf();
    error Expired();
    error Slippage();
    error NotTrading();
    error NotPending();
    error GraduationGas();

    constructor(address hook_, address quote_) {
        factory = msg.sender;
        hook = ICurveFeeSink(hook_);
        quoteAsset = quote_;
        IERC20(quote_).forceApprove(hook_, type(uint256).max); // fees go to the hook as they are charged
    }

    /// Factory only, at launch, after sending the whole supply here and registering the pool with the hook.
    function open(
        address token,
        uint256 launchId,
        PoolId poolId,
        uint256 supply,
        uint256 startMcap,
        uint16 buyFeeBps,
        uint16 sellFeeBps
    ) external {
        if (msg.sender != factory) revert OnlyFactory();
        Sale storage s = _sales[token];
        s.curve = B.init(supply, startMcap);
        (s.q, s.t) = (s.curve.q0, s.curve.t0);
        s.supply = supply;
        s.launchId = launchId;
        s.poolId = poolId;
        s.buyFeeBps = buyFeeBps;
        s.sellFeeBps = sellFeeBps;
        s.state = TRADING;
        emit Opened(token, launchId, supply, startMcap, s.curve);
    }

    // ───────────────────────── trading ─────────────────────────

    /// @notice Buys `token` with `amountIn` of the quote asset, pulled from the caller (approve first).
    /// The fee is the launch's buy tier of what is spent. The buy that reaches graduation takes exactly the tokens
    /// left, pays only for those (plus their fee) and gets the rest back in what it paid with; it then graduates the
    /// launch.
    function buy(address token, uint256 amountIn, uint256 minOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 out)
    {
        if (block.timestamp > deadline) revert Expired();
        IERC20(quoteAsset).safeTransferFrom(msg.sender, address(this), amountIn);
        Sale storage s = _sales[token];
        if (s.state != TRADING) revert NotTrading();
        uint256 bps = s.buyFeeBps;
        uint256 fee = amountIn * bps / BPS; // as the hook's exact-in fee
        uint256 used;
        (out, used) = B.buy(s.curve, s.q, s.t, amountIn - fee);
        if (used < amountIn - fee) {
            // Graduating buy: the fee on what is actually spent, grossed up as the hook does for exact-out.
            fee = Math.min(used * bps / (BPS - bps), amountIn - used);
        }
        if (out < minOut) revert Slippage();
        s.q += used;
        s.t -= out;
        totalReserves += used;
        bool graduating = s.t == s.curve.tGrad;
        if (graduating) s.state = PENDING;
        emit Trade(token, msg.sender, true, used, out, fee, s.q, s.t);

        hook.chargeCurveFee(s.poolId, fee, true);
        IERC20(token).safeTransfer(msg.sender, out);
        uint256 refund = amountIn - used - fee;
        if (refund != 0) IERC20(quoteAsset).safeTransfer(msg.sender, refund);

        if (graduating) {
            if (gasleft() < GRADUATION_GAS) revert GraduationGas();
            // Never lets a graduation failure undo the buy: the launch stays PENDING for `graduate`.
            try this.graduateFrom(token) {}
            catch (bytes memory reason) {
                emit GraduationPending(token, reason);
            }
        }
    }

    /// @notice Sells `tokensIn` of `token` back to its curve for the quote asset. The fee is the launch's sell tier of
    /// the quote paid out; `minOut` is checked after it.
    function sell(address token, uint256 tokensIn, uint256 minOut, uint256 deadline)
        external
        nonReentrant
        returns (uint256 out)
    {
        if (block.timestamp > deadline) revert Expired();
        Sale storage s = _sales[token];
        if (s.state != TRADING) revert NotTrading();
        uint256 quoteOut = B.sell(s.curve, s.q, s.t, tokensIn);
        uint256 fee = quoteOut * s.sellFeeBps / BPS;
        out = quoteOut - fee;
        if (out < minOut) revert Slippage();
        s.q -= quoteOut;
        s.t += tokensIn;
        totalReserves -= quoteOut;
        emit Trade(token, msg.sender, false, quoteOut, tokensIn, fee, s.q, s.t);

        IERC20(token).safeTransferFrom(msg.sender, address(this), tokensIn);
        hook.chargeCurveFee(s.poolId, fee, false);
        IERC20(quoteAsset).safeTransfer(msg.sender, out);
    }

    // ───────────────────────── graduation ─────────────────────────

    /// @notice Finishes a graduation that failed inside its buy. Anyone can call it; it only ever moves the launch's
    /// own reserves to its locked pool.
    function graduate(address token) external nonReentrant {
        if (_sales[token].state != PENDING) revert NotPending();
        _graduate(token);
    }

    /// The buy's graduation attempt, called on this contract so a failure can be caught. Self only.
    function graduateFrom(address token) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _graduate(token);
    }

    function _graduate(address token) private {
        Sale storage s = _sales[token];
        (uint256 lpTokens, uint256 lpQuote) = B.graduationLiquidity(s.curve, s.supply, s.q);
        s.state = GRADUATED;
        totalReserves -= lpQuote;
        IERC20(token).safeTransfer(factory, lpTokens);
        IERC20(quoteAsset).safeTransfer(factory, lpQuote);
        IGraduationFactory(factory).graduateBonding(s.launchId, lpTokens, lpQuote);
        emit Graduated(token, s.launchId, lpTokens, lpQuote);
    }

    // ───────────────────────── views ─────────────────────────

    function saleOf(address token) external view returns (Sale memory) {
        return _sales[token];
    }

    /// Tokens out and quote taken (fee included) for a buy of `amountIn` now; the app quotes with the same math.
    function quoteBuy(address token, uint256 amountIn) external view returns (uint256 out, uint256 spent) {
        Sale storage s = _sales[token];
        if (s.state != TRADING) revert NotTrading();
        uint256 bps = s.buyFeeBps;
        uint256 fee = amountIn * bps / BPS;
        uint256 used;
        (out, used) = B.buy(s.curve, s.q, s.t, amountIn - fee);
        if (used < amountIn - fee) fee = Math.min(used * bps / (BPS - bps), amountIn - used);
        spent = used + fee;
    }

    /// Quote out, after the fee, for a sell of `tokensIn` now.
    function quoteSell(address token, uint256 tokensIn) external view returns (uint256 out) {
        Sale storage s = _sales[token];
        if (s.state != TRADING) revert NotTrading();
        uint256 quoteOut = B.sell(s.curve, s.q, s.t, tokensIn);
        out = quoteOut - quoteOut * s.sellFeeBps / BPS;
    }
}
