// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IV4Router} from "@uniswap/v4-periphery/src/interfaces/IV4Router.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

/// Uniswap's Elysium v4 quoter (QuoteExactSingleParams layout).
interface IV4QuoterLive {
    struct QuoteExactSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 exactAmount;
        bytes hookData;
    }

    function quoteExactInputSingle(QuoteExactSingleParams memory params)
        external
        returns (uint256 amountOut, uint256 gasEstimate);
    function quoteExactOutputSingle(QuoteExactSingleParams memory params)
        external
        returns (uint256 amountIn, uint256 gasEstimate);
}

/// Launch pools traded through the real Elysium Universal Routers (Uniswap sdks#782, chain 99901),
/// paying through the real Permit2, with amounts cross-checked against the real V4Quoter.
contract UniversalRouterForkTest is ForkBase {
    address constant UR_2_2_0 = 0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a;
    address constant UR_2_1_2 = 0xA13f7611115752DEB2B13813BDDE16A5073e4b45;
    address constant QUOTER = 0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5;
    uint8 constant V4_SWAP = 0x10;

    struct SingleNew {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amount;
        uint128 limit;
        uint256 minHopPriceX36;
        bytes hookData;
    }

    function _single(PoolKey memory key, bool zeroForOne, uint128 amount, uint128 limit)
        internal
        pure
        returns (bytes memory)
    {
        // Layout confirmed on both live routers: calldata with minHopPriceX36 decodes, the launch-era one does not.
        return abi.encode(SingleNew(key, zeroForOne, amount, limit, 0, ""));
    }

    /// One V4_SWAP command: swap, SETTLE_ALL input (max), TAKE_ALL output (min).
    function _ur(address ur, address who, uint256 id, bool buy, bool exactIn, uint128 amount, uint128 limit) internal {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        PoolKey memory key = _key(id);
        bool zeroForOne = buy == (l.quote < l.token);
        (Currency cin, Currency cout) = zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        bytes[] memory params = new bytes[](3);
        params[0] = _single(key, zeroForOne, amount, limit);
        params[1] = abi.encode(cin, exactIn ? uint256(amount) : uint256(limit));
        params[2] = abi.encode(cout, exactIn ? uint256(limit) : uint256(amount));
        bytes memory actions = abi.encodePacked(
            uint8(exactIn ? Actions.SWAP_EXACT_IN_SINGLE : Actions.SWAP_EXACT_OUT_SINGLE),
            uint8(Actions.SETTLE_ALL),
            uint8(Actions.TAKE_ALL)
        );
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, params);
        vm.startPrank(who);
        IERC20(Currency.unwrap(cin)).approve(Elysium.PERMIT2, type(uint256).max);
        IAllowanceTransfer(Elysium.PERMIT2).approve(Currency.unwrap(cin), ur, type(uint160).max, type(uint48).max);
        IUniversalRouter(ur).execute(abi.encodePacked(V4_SWAP), inputs, block.timestamp);
        vm.stopPrank();
    }

    function _quote(uint256 id, bool buy, bool exactIn, uint128 amount) internal returns (uint256 q) {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        IV4QuoterLive.QuoteExactSingleParams memory p =
            IV4QuoterLive.QuoteExactSingleParams(_key(id), buy == (l.quote < l.token), amount, "");
        (q,) =
            exactIn ? IV4QuoterLive(QUOTER).quoteExactInputSingle(p) : IV4QuoterLive(QUOTER).quoteExactOutputSingle(p);
    }

    function _allModes(address ur) internal {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        IERC20 w = IERC20(Elysium.WHYPE);
        _fundWhype(alice, 10 ether);

        // exact-in buy: spends exactly 1 WHYPE, receives exactly the quoted amount, 2% fee.
        uint256 q = _quote(id, true, true, 1 ether);
        _ur(ur, alice, id, true, true, 1 ether, uint128(q));
        assertEq(w.balanceOf(alice), 9 ether);
        assertEq(t.balanceOf(alice), q, "quoter matches router incl. hook fee");
        assertEq(_fees(pid), 0.02 ether);

        // exact-in sell: quoted output, fee 3% of the gross executed quote.
        uint128 sellAmt = uint128(t.balanceOf(alice) / 2);
        q = _quote(id, false, true, sellAmt);
        uint256 f0 = _fees(pid);
        _ur(ur, alice, id, false, true, sellAmt, uint128(q));
        uint256 fee = _fees(pid) - f0;
        assertEq(w.balanceOf(alice), 9 ether + q);
        assertEq(fee, (q + fee) * 300 / 10_000);

        // exact-out buy: exact tokens out, pays the quoted input, fee 2% of executed quote.
        uint256 wb = w.balanceOf(alice);
        uint256 tb = t.balanceOf(alice);
        q = _quote(id, true, false, 1_000_000 ether);
        f0 = _fees(pid);
        _ur(ur, alice, id, true, false, 1_000_000 ether, uint128(q));
        fee = _fees(pid) - f0;
        assertEq(t.balanceOf(alice) - tb, 1_000_000 ether);
        assertEq(wb - w.balanceOf(alice), q);
        assertEq(fee, (q - fee) * 200 / 9_800);

        // exact-out sell: exactly 0.01 WHYPE out, fee exactly 3% of it.
        wb = w.balanceOf(alice);
        tb = t.balanceOf(alice);
        q = _quote(id, false, false, 0.01 ether);
        f0 = _fees(pid);
        _ur(ur, alice, id, false, false, 0.01 ether, uint128(q));
        assertEq(w.balanceOf(alice) - wb, 0.01 ether);
        assertEq(tb - t.balanceOf(alice), q);
        assertEq(_fees(pid) - f0, uint256(0.01 ether) * 300 / 9_700);

        // Router keeps nothing; hook claims back every pending fee.
        assertEq(w.balanceOf(ur), 0);
        assertEq(t.balanceOf(ur), 0);
        assertEq(t.claimable(ur), 0);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(Elysium.WHYPE))), _fees(pid));
    }

    function test_ur220_allFourModes() public {
        _allModes(UR_2_2_0);
    }

    function test_ur212_allFourModes() public {
        _allModes(UR_2_1_2);
    }

    function test_ur_slippageAndPartialFillReverts() public {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        _fundWhype(alice, 10 ether);
        uint256 q = _quote(id, true, true, 1 ether);
        vm.expectRevert(); // V4TooLittleReceived: hook fee is visible to slippage checks
        this.urExternal(UR_2_2_0, alice, id, true, true, 1 ether, uint128(q + 1));
        _ur(UR_2_2_0, alice, id, true, true, 1 ether, uint128(q));

        // The pool holds ~0.97 WHYPE of quote; an exact-out sell for 5 WHYPE cannot fill and must revert
        // (hook PartialFill) instead of charging a fee on 5 WHYPE.
        uint256 bal = t.balanceOf(alice);
        vm.expectRevert();
        this.urExternal(UR_2_2_0, alice, id, false, false, 5 ether, uint128(bal));
        assertEq(t.balanceOf(alice), bal);
    }

    function urExternal(address ur, address who, uint256 id, bool buy, bool exactIn, uint128 amount, uint128 limit)
        external
    {
        _ur(ur, who, id, buy, exactIn, amount, limit);
    }

    // ───────────── native HYPE: the router wraps and unwraps in the same transaction ─────────────
    // Router commands (Universal Router Commands.sol) and v4 action constants, as web/src/lib/mopsy.ts encodes them.
    uint8 constant WRAP_ETH = 0x0b;
    uint8 constant UNWRAP_WETH = 0x0c;
    address constant MSG_SENDER = address(1);
    address constant ADDRESS_THIS = address(2);

    /// Buy with HYPE: WRAP_ETH exactly the amount into the router, swap exact-in, SETTLE exactly that amount from the
    /// router's WHYPE (any other debt leaves a delta and reverts), take the tokens to the buyer. No approvals, no
    /// whole-balance command, so nothing else the router holds can reach the buyer.
    function _nativeBuy(address ur, address who, uint256 id, uint128 amountIn, uint128 minOut, uint256 value) public {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        PoolKey memory key = _key(id);
        bool zeroForOne = l.quote < l.token;
        bytes[] memory params = new bytes[](3);
        params[0] = _single(key, zeroForOne, amountIn, minOut);
        params[1] = abi.encode(Currency.wrap(l.quote), uint256(amountIn), false); // SETTLE exactly, router pays
        params[2] = abi.encode(Currency.wrap(l.token), uint256(minOut)); // TAKE_ALL to the caller
        bytes[] memory inputs = new bytes[](2);
        inputs[0] = abi.encode(ADDRESS_THIS, uint256(amountIn));
        inputs[1] = abi.encode(
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE), uint8(Actions.TAKE_ALL)),
            params
        );
        vm.prank(who);
        IUniversalRouter(ur).execute{value: value}(abi.encodePacked(WRAP_ETH, V4_SWAP), inputs, block.timestamp);
    }

    uint8 constant TRANSFER = 0x05; // an exact amount of a token (address(0) = native HYPE) from the router

    /// Sell for HYPE, exact-out: the seller receives exactly `hypeOut` HYPE and sells at most `maxIn` tokens (the
    /// slippage limit). The WHYPE out is taken to the router, the router unwraps its WHYPE into itself, then
    /// TRANSFERs exactly `hypeOut`. The router can only unwrap its whole WHYPE balance, so this keeps any stray WHYPE
    /// in the router (as HYPE) instead of paying it to the seller.
    function _nativeSell(address ur, address who, uint256 id, uint128 hypeOut, uint128 maxIn) public {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        bool zeroForOne = l.token < l.quote;
        bytes[] memory params = new bytes[](3);
        params[0] = _single(_key(id), zeroForOne, hypeOut, maxIn);
        params[1] = abi.encode(Currency.wrap(l.token), uint256(maxIn)); // SETTLE_ALL: the debt, at most maxIn
        params[2] = abi.encode(Currency.wrap(l.quote), ADDRESS_THIS, uint256(hypeOut)); // TAKE exactly
        bytes[] memory inputs = new bytes[](3);
        inputs[0] = abi.encode(
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE)),
            params
        );
        inputs[1] = abi.encode(ADDRESS_THIS, uint256(hypeOut)); // UNWRAP_WETH into the router itself
        inputs[2] = abi.encode(address(0), MSG_SENDER, uint256(hypeOut)); // TRANSFER exactly hypeOut HYPE
        vm.startPrank(who);
        IERC20(l.token).approve(Elysium.PERMIT2, type(uint256).max);
        IAllowanceTransfer(Elysium.PERMIT2).approve(l.token, ur, type(uint160).max, type(uint48).max);
        IUniversalRouter(ur).execute(abi.encodePacked(V4_SWAP, UNWRAP_WETH, TRANSFER), inputs, block.timestamp);
        vm.stopPrank();
    }

    function _routerEmpty(address ur, LaunchToken t) internal view {
        assertEq(IERC20(Elysium.WHYPE).balanceOf(ur), 0, "router WHYPE");
        assertEq(t.balanceOf(ur), 0, "router tokens");
        assertEq(ur.balance, 0, "router HYPE");
    }

    function _nativeRoundTrip(address ur) internal {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        IERC20 w = IERC20(Elysium.WHYPE);
        vm.deal(alice, 10 ether);

        // Buy with 1 HYPE: same tokens and the same 2% fee as the WHYPE path, no WHYPE left anywhere.
        uint256 q = _quote(id, true, true, 1 ether);
        _nativeBuy(ur, alice, id, 1 ether, uint128(q), 1 ether);
        assertEq(alice.balance, 9 ether);
        assertEq(t.balanceOf(alice), q, "quoter matches the native route");
        assertEq(w.balanceOf(alice), 0);
        assertEq(_fees(pid), 0.02 ether);
        _routerEmpty(ur, t);

        // Sell for exactly 0.5 HYPE: the quoted tokens go in, exactly 0.5 HYPE arrives as native HYPE; the fee is 3%
        // of the gross output, in WHYPE, to the hook (as on the WHYPE route).
        uint256 tokensIn = _quote(id, false, false, 0.5 ether);
        uint256 t0 = t.balanceOf(alice);
        uint256 f0 = _fees(pid);
        _nativeSell(ur, alice, id, 0.5 ether, uint128(tokensIn));
        assertEq(alice.balance, 9.5 ether, "exactly the named HYPE");
        assertEq(t0 - t.balanceOf(alice), tokensIn, "exactly the quoted tokens");
        assertEq(w.balanceOf(alice), 0);
        assertEq(_fees(pid) - f0, uint256(0.5 ether) * 300 / 9_700);
        _routerEmpty(ur, t);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(Elysium.WHYPE))), _fees(pid));
    }

    function test_native_ur220_buyAndSell() public {
        _nativeRoundTrip(UR_2_2_0);
    }

    function test_native_ur212_buyAndSell() public {
        _nativeRoundTrip(UR_2_1_2);
    }

    /// Regression: HYPE or WHYPE already sitting in the router (sent there by mistake, or by someone else) never
    /// reaches a native buyer. The buyer pays exactly the amount and gets exactly the quote; the router's balances are
    /// what they were.
    function test_native_buyNeverTouchesStrayRouterBalances() public {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        IERC20 w = IERC20(Elysium.WHYPE);
        for (uint256 i; i < 2; ++i) {
            address ur = i == 0 ? UR_2_2_0 : UR_2_1_2;
            _fundWhype(ur, 2 ether); // stray WHYPE
            vm.deal(ur, 3 ether); // stray HYPE (after the wrap above, which spent the dealt HYPE)
            vm.deal(alice, 10 ether);
            uint256 t0 = t.balanceOf(alice);
            uint256 q = _quote(id, true, true, 1 ether);
            _nativeBuy(ur, alice, id, 1 ether, uint128(q), 1 ether);
            assertEq(alice.balance, 9 ether, "paid exactly 1 HYPE, received nothing back");
            assertEq(t.balanceOf(alice) - t0, q, "exactly the quote");
            assertEq(w.balanceOf(alice), 0);
            assertEq(ur.balance, 3 ether, "stray HYPE untouched");
            assertEq(w.balanceOf(ur), 2 ether, "stray WHYPE untouched");
            assertEq(t.balanceOf(ur), 0);
        }
    }

    /// HYPE sent beyond the amount stays behind in the router (the app always sends exactly the amount), and the swap
    /// is still exact: the router can't be made to spend more than the amount for the buyer.
    function test_native_buySpendsExactlyTheAmount() public {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        vm.deal(alice, 10 ether);
        uint256 q = _quote(id, true, true, 1 ether);
        _nativeBuy(UR_2_2_0, alice, id, 1 ether, uint128(q), 1.5 ether);
        assertEq(t.balanceOf(alice), q);
        assertEq(UR_2_2_0.balance, 0.5 ether, "the excess is not swapped or refunded");
        assertEq(IERC20(Elysium.WHYPE).balanceOf(UR_2_2_0), 0);
    }

    function _seedStray(address ur) internal {
        _fundWhype(ur, 2 ether);
        vm.deal(ur, 3 ether);
    }

    /// Regression: a HYPE sell pays exactly the named HYPE for exactly the quoted tokens, on both routers, and never
    /// pays out what else the router holds. The stray value stays in the router (its WHYPE ends up as HYPE: 3 + 2).
    function test_native_sellPaysExactHype_neverTouchesStrayRouterBalances() public {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        vm.deal(alice, 10 ether);
        _nativeBuy(UR_2_2_0, alice, id, 2 ether, 0, 2 ether);
        for (uint256 i; i < 2; ++i) {
            address ur = i == 0 ? UR_2_2_0 : UR_2_1_2;
            _seedStray(ur);
            uint128 out = 0.1 ether;
            uint256 tokensIn = _quote(id, false, false, out);
            uint256 h0 = alice.balance;
            uint256 t0 = t.balanceOf(alice);
            uint256 f0 = _fees(pid);
            _nativeSell(ur, alice, id, out, uint128(tokensIn));
            assertEq(alice.balance - h0, out, "exactly the named HYPE");
            assertEq(t0 - t.balanceOf(alice), tokensIn, "exactly the quoted tokens");
            assertEq(IERC20(Elysium.WHYPE).balanceOf(alice), 0);
            assertEq(_fees(pid) - f0, uint256(out) * 300 / 9_700, "fee as on the WHYPE route");
            assertEq(ur.balance + IERC20(Elysium.WHYPE).balanceOf(ur), 5 ether, "stray value stays in the router");
            assertEq(t.balanceOf(ur), 0);
        }
        // Slippage: one token fewer than the quote reverts, nothing moves.
        _seedStray(UR_2_2_0);
        uint256 need = _quote(id, false, false, 0.1 ether);
        uint256 h1 = alice.balance;
        vm.expectPartialRevert(IV4Router.V4TooMuchRequested.selector);
        this._nativeSell(UR_2_2_0, alice, id, 0.1 ether, uint128(need - 1));
        assertEq(alice.balance, h1);
    }

    /// Slippage holds on both native routes, too little HYPE sent reverts, and a revert moves nothing.
    function test_native_slippageAndShortValueRevert() public {
        (uint256 id, LaunchToken t) = _launch(_params(Elysium.WHYPE));
        vm.deal(alice, 10 ether);
        uint256 q = _quote(id, true, true, 1 ether);
        vm.expectPartialRevert(IV4Router.V4TooLittleReceived.selector);
        this._nativeBuy(UR_2_2_0, alice, id, 1 ether, uint128(q + 1), 1 ether);
        vm.expectRevert(bytes4(keccak256("InsufficientETH()"))); // the router's WRAP_ETH: less sent than the amount
        this._nativeBuy(UR_2_2_0, alice, id, 1 ether, uint128(q), 0.5 ether);
        assertEq(alice.balance, 10 ether);
        assertEq(t.balanceOf(alice), 0);

        _nativeBuy(UR_2_2_0, alice, id, 1 ether, uint128(q), 1 ether);
        uint256 need = _quote(id, false, false, 0.5 ether);
        uint256 bal = alice.balance;
        uint256 held = t.balanceOf(alice);
        vm.expectPartialRevert(IV4Router.V4TooMuchRequested.selector); // one token under what the HYPE needs
        this._nativeSell(UR_2_2_0, alice, id, 0.5 ether, uint128(need - 1));
        assertEq(alice.balance, bal);
        assertEq(t.balanceOf(alice), held);
        _routerEmpty(UR_2_2_0, t);
    }
}
