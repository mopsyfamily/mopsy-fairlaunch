// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BondingCurveV3} from "../../src/BondingCurveV3.sol";

contract MockERC20 is ERC20 {
    constructor(string memory n) ERC20(n, n) {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// Plays the hook: takes each curve fee as the real hook does (transferFrom the curve).
contract FeeSink {
    IERC20 public immutable quote;
    uint256 public taken;

    constructor(IERC20 q) {
        quote = q;
    }

    function chargeCurveFee(PoolId, uint256 fee, bool) external {
        quote.transferFrom(msg.sender, address(this), fee);
        taken += fee;
    }
}

/// Plays the factory (deploys the curve, opens sales, receives graduations) and drives random buys and sells across
/// two concurrent sales, with a MOPSY-like 18-decimal ERC-20 quote.
contract CurveHandler is Test {
    uint256 constant SUPPLY = 1_000_000_000 ether;
    uint256 constant START = 10_000_000 ether; // the V3 bonding start

    MockERC20 public quote = new MockERC20("MOPSY");
    FeeSink public sink = new FeeSink(quote);
    BondingCurveV3 public curve;
    address[2] public tokens;
    address[3] public actors = [makeAddr("a0"), makeAddr("a1"), makeAddr("a2")];

    uint256 public paidIn; // quote that left buyers
    uint256 public paidOut; // quote that reached sellers
    uint256 public graduatedQuote; // quote the curve handed to the factory at graduation
    uint256 public graduatedTokens;
    uint256 public roundTripGain; // a buy then an immediate sell of what it bought must never profit

    constructor() {
        curve = new BondingCurveV3(address(sink), address(quote));
        for (uint256 i; i < 2; ++i) {
            MockERC20 t = new MockERC20("T");
            t.mint(address(curve), SUPPLY);
            tokens[i] = address(t);
            curve.open(
                address(t), i, PoolId.wrap(bytes32(i + 1)), SUPPLY, START, i == 0 ? 100 : 500, i == 0 ? 200 : 500
            );
        }
    }

    function graduateBonding(uint256, uint256 t, uint256 q) external {
        graduatedTokens += t;
        graduatedQuote += q;
    }

    function _trading(address token) internal view returns (bool) {
        return curve.saleOf(token).state == curve.TRADING();
    }

    function buy(uint256 who, uint256 which, uint256 amt) external {
        address a = actors[who % 3];
        address token = tokens[which % 2];
        if (!_trading(token)) return;
        amt = bound(amt, 1, 60_000_000 ether); // up to past graduation (~32.8M + fees)
        quote.mint(a, amt);
        uint256 before = quote.balanceOf(a);
        vm.startPrank(a);
        quote.approve(address(curve), amt);
        try curve.buy(token, amt, 0, block.timestamp) {} catch {}
        vm.stopPrank();
        paidIn += before - quote.balanceOf(a);
    }

    function sell(uint256 who, uint256 which, uint256 frac) external {
        address a = actors[who % 3];
        address token = tokens[which % 2];
        if (!_trading(token)) return;
        uint256 amt = IERC20(token).balanceOf(a) * bound(frac, 0, 100) / 100;
        if (amt == 0) return;
        uint256 before = quote.balanceOf(a);
        vm.startPrank(a);
        IERC20(token).approve(address(curve), amt);
        try curve.sell(token, amt, 0, block.timestamp) {} catch {}
        vm.stopPrank();
        paidOut += quote.balanceOf(a) - before;
    }

    function roundTrip(uint256 which, uint256 amt) external {
        address a = makeAddr("tripper");
        address token = tokens[which % 2];
        if (!_trading(token)) return;
        amt = bound(amt, 1e6, 5_000_000 ether);
        (uint256 out,) = curve.quoteBuy(token, amt);
        if (curve.saleOf(token).t - out <= curve.saleOf(token).curve.tGrad) return; // would graduate
        quote.mint(a, amt);
        vm.startPrank(a);
        quote.approve(address(curve), amt);
        uint256 got = curve.buy(token, amt, 0, block.timestamp);
        IERC20(token).approve(address(curve), got);
        uint256 back = curve.sell(token, got, 0, block.timestamp);
        vm.stopPrank();
        paidIn += amt;
        paidOut += back;
        if (back > amt) roundTripGain += back - amt;
    }
}

/// BondingCurveV3 books with an ERC-20 quote: every unit of quote is accounted for, reserves are always fully
/// backed, each sale's tokens and reserve match its curve, and no round trip profits.
contract CurveInvariantsV3 is Test {
    CurveHandler h;

    function setUp() public {
        h = new CurveHandler();
        targetContract(address(h));
        bytes4[] memory s = new bytes4[](3);
        s[0] = CurveHandler.buy.selector;
        s[1] = CurveHandler.sell.selector;
        s[2] = CurveHandler.roundTrip.selector;
        targetSelector(FuzzSelector(address(h), s));
    }

    function invariant_quoteFullyAccounted() public view {
        BondingCurveV3 c = h.curve();
        IERC20 q = h.quote();
        assertEq(q.balanceOf(address(c)), c.totalReserves(), "curve holds exactly its reserves");
        assertEq(h.paidIn(), h.paidOut() + c.totalReserves() + h.sink().taken() + h.graduatedQuote(), "quote conserved");
    }

    function invariant_salesMatchTheirCurves() public view {
        BondingCurveV3 c = h.curve();
        uint256 reserves;
        for (uint256 i; i < 2; ++i) {
            address token = h.tokens(i);
            BondingCurveV3.Sale memory s = c.saleOf(token);
            if (s.state == c.GRADUATED()) continue;
            assertEq(IERC20(token).balanceOf(address(c)), s.supply - (s.curve.t0 - s.t), "tokens held = unsold");
            assertGe(s.t, s.curve.tGrad, "never past graduation");
            assertGe(s.q, s.curve.q0, "reserve never below its start");
            reserves += s.q - s.curve.q0;
        }
        assertEq(reserves, c.totalReserves(), "total = sum of live sales");
    }

    function invariant_noRoundTripProfit() public view {
        assertEq(h.roundTripGain(), 0);
    }

    /// The handler can drive a sale through graduation, so the books above are checked across it too.
    function test_handlerGraduatesASale() public {
        h.buy(0, 0, 60_000_000 ether);
        assertEq(h.curve().saleOf(h.tokens(0)).state, h.curve().GRADUATED());
        assertGt(h.graduatedQuote(), 32_000_000 ether);
        invariant_quoteFullyAccounted();
        invariant_salesMatchTheirCurves();
    }
}
