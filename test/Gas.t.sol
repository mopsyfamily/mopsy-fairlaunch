// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {console} from "forge-std/console.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {Elysium} from "../src/Elysium.sol";

interface IUniversalRouterGas {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

contract PlainToken is ERC20 {
    constructor(uint256 s) ERC20("Plain", "PLN") {
        _mint(msg.sender, s);
    }
}

/// Swap gas through the real Elysium Universal Router: a plain v4 pool (no hook) versus MOPSY pools with the
/// same LP fee, tick spacing, price and single-sided liquidity shape. Prints a table; asserts loose ceilings so
/// a regression shows up in CI. Run: forge test --match-contract SwapGas -vv
contract SwapGasForkTest is ForkBase {
    address constant UR = 0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a; // UR 2.2.0
    address constant WHYPE = Elysium.WHYPE;
    address trader = makeAddr("gas-trader");

    struct Single {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amount;
        uint128 limit;
        uint256 minHopPriceX36;
        bytes hookData;
    }

    /// Plain pool: same fee tier, spacing, opening tick and single-sided range the factory uses.
    function _plainPool() internal returns (PoolKey memory key, address token) {
        PlainToken t = new PlainToken(SUPPLY);
        token = address(t);
        bool tokenIs0 = token < WHYPE;
        key = PoolKey(
            Currency.wrap(tokenIs0 ? token : WHYPE),
            Currency.wrap(tokenIs0 ? WHYPE : token),
            10_000,
            200,
            IHooks(address(0))
        );
        int24 maxUsable = TickMath.MAX_TICK / 200 * 200;
        int24 poolTick = tokenIs0 ? START_TICK : -START_TICK;
        (int24 lo, int24 hi) = tokenIs0 ? (poolTick, maxUsable) : (-maxUsable, poolTick);
        pm.initialize(key, TickMath.getSqrtPriceAtTick(poolTick));
        uint128 liq = tokenIs0
            ? LiquidityAmounts.getLiquidityForAmount0(
                TickMath.getSqrtPriceAtTick(lo), TickMath.getSqrtPriceAtTick(hi), SUPPLY
            )
            : LiquidityAmounts.getLiquidityForAmount1(
                TickMath.getSqrtPriceAtTick(lo), TickMath.getSqrtPriceAtTick(hi), SUPPLY
            );
        t.approve(Elysium.PERMIT2, SUPPLY);
        IAllowanceTransfer(Elysium.PERMIT2).approve(token, address(posm), uint160(SUPPLY), uint48(block.timestamp + 1));
        bytes[] memory p = new bytes[](2);
        p[0] = abi.encode(
            key, lo, hi, uint256(liq), tokenIs0 ? SUPPLY : 0, tokenIs0 ? 0 : SUPPLY, address(this), bytes("")
        );
        p[1] = abi.encode(key.currency0, key.currency1);
        posm.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), p), block.timestamp
        );
    }

    function _approve(address token) internal {
        vm.startPrank(trader);
        IERC20(token).approve(Elysium.PERMIT2, type(uint256).max);
        IAllowanceTransfer(Elysium.PERMIT2).approve(token, UR, type(uint160).max, type(uint48).max);
        vm.stopPrank();
    }

    /// Exact-in swap through the router, as the frontend encodes it. Returns gas used by execute().
    function _swap(PoolKey memory key, address token, bool buy, uint128 amountIn) internal returns (uint256 gasUsed) {
        bool zeroForOne = buy == (WHYPE == Currency.unwrap(key.currency0));
        (Currency cin, Currency cout) = zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(Single(key, zeroForOne, amountIn, 0, 0, ""));
        params[1] = abi.encode(cin, uint256(amountIn));
        params[2] = abi.encode(cout, uint256(0));
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)),
            params
        );
        token; // both currencies are pre-approved
        vm.prank(trader);
        uint256 g = gasleft();
        IUniversalRouterGas(UR).execute(abi.encodePacked(uint8(0x10)), inputs, block.timestamp);
        gasUsed = g - gasleft();
    }

    /// buy (cold), buy (warm), sell (cold side), sell (warm)
    function _measure(PoolKey memory key, address token) internal returns (uint256[4] memory g) {
        _approve(WHYPE);
        _approve(token);
        g[0] = _swap(key, token, true, 1 ether);
        g[1] = _swap(key, token, true, 1 ether);
        uint128 half = uint128(IERC20(token).balanceOf(trader) / 4);
        g[2] = _swap(key, token, false, half);
        g[3] = _swap(key, token, false, half);
    }

    function _mopsy(uint16 rewardBps) internal returns (PoolKey memory key, address token) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = rewardBps;
        (uint256 id,) = _launch(p);
        key = _key(id);
        token = factory.getLaunch(id).token;
    }

    function test_gas_swapOverheadVersusPlainPool() public {
        _fundWhype(trader, 100 ether);
        // A holder other than the trader, so reward crediting does real work on every swap.
        (PoolKey memory k0, address t0) = _plainPool();
        uint256[4] memory plain = _measure(k0, t0);

        (PoolKey memory k1, address t1) = _mopsy(0);
        uint256[4] memory noRewards = _measure(k1, t1);

        (PoolKey memory k2, address t2) = _mopsy(5_000);
        _fundWhype(alice, 5 ether);
        _swap_as(alice, k2, 2 ether); // eligible holders exist before the measured swaps
        uint256[4] memory rewards = _measure(k2, t2);

        string[4] memory label = ["buy  (first)", "buy  (repeat)", "sell (first)", "sell (repeat)"];
        console.log("swap through Universal Router 2.2.0, gas used by execute():");
        console.log("                 plain v4   MOPSY 0% rewards   MOPSY 50% rewards");
        for (uint256 i; i < 4; ++i) {
            console.log(label[i], plain[i], noRewards[i], rewards[i]);
        }
        console.log("overhead, repeat buy  (no rewards / rewards):", noRewards[1] - plain[1], rewards[1] - plain[1]);
        console.log("overhead, repeat sell (no rewards / rewards):", noRewards[3] - plain[3], rewards[3] - plain[3]);

        // Loose ceilings: the hook must stay well under the cost of a second swap.
        assertLt(rewards[1] - plain[1], 120_000, "buy overhead");
        assertLt(rewards[3] - plain[3], 120_000, "sell overhead");
    }

    function _swap_as(address who, PoolKey memory key, uint128 amountIn) internal {
        address prev = trader;
        trader = who;
        _approve(WHYPE);
        _swap(key, address(0), true, amountIn);
        trader = prev;
    }
}
