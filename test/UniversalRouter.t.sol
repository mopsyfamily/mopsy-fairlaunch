// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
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
        assertEq(hook.pendingFees(pid), 0.02 ether);

        // exact-in sell: quoted output, fee 3% of the gross executed quote.
        uint128 sellAmt = uint128(t.balanceOf(alice) / 2);
        q = _quote(id, false, true, sellAmt);
        uint256 f0 = hook.pendingFees(pid);
        _ur(ur, alice, id, false, true, sellAmt, uint128(q));
        uint256 fee = hook.pendingFees(pid) - f0;
        assertEq(w.balanceOf(alice), 9 ether + q);
        assertEq(fee, (q + fee) * 300 / 10_000);

        // exact-out buy: exact tokens out, pays the quoted input, fee 2% of executed quote.
        uint256 wb = w.balanceOf(alice);
        uint256 tb = t.balanceOf(alice);
        q = _quote(id, true, false, 1_000_000 ether);
        f0 = hook.pendingFees(pid);
        _ur(ur, alice, id, true, false, 1_000_000 ether, uint128(q));
        fee = hook.pendingFees(pid) - f0;
        assertEq(t.balanceOf(alice) - tb, 1_000_000 ether);
        assertEq(wb - w.balanceOf(alice), q);
        assertEq(fee, (q - fee) * 200 / 9_800);

        // exact-out sell: exactly 0.01 WHYPE out, fee exactly 3% of it.
        wb = w.balanceOf(alice);
        tb = t.balanceOf(alice);
        q = _quote(id, false, false, 0.01 ether);
        f0 = hook.pendingFees(pid);
        _ur(ur, alice, id, false, false, 0.01 ether, uint128(q));
        assertEq(w.balanceOf(alice) - wb, 0.01 ether);
        assertEq(tb - t.balanceOf(alice), q);
        assertEq(hook.pendingFees(pid) - f0, uint256(0.01 ether) * 300 / 9_700);

        // Router keeps nothing; hook claims back every pending fee.
        assertEq(w.balanceOf(ur), 0);
        assertEq(t.balanceOf(ur), 0);
        assertEq(t.claimable(ur), 0);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(Elysium.WHYPE))), hook.pendingFees(pid));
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
}
