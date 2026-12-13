// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactoryV3} from "../../src/FairLaunchFactoryV3.sol";
import {FairLaunchHook} from "../../src/FairLaunchHook.sol";
import {ProtocolFeeVault} from "../../src/ProtocolFeeVault.sol";
import {ProtocolLPLocker} from "../../src/ProtocolLPLocker.sol";
import {SocialFeeVaultV3} from "../../src/SocialFeeVaultV3.sol";
import {BondingCurveV3} from "../../src/BondingCurveV3.sol";
import {LaunchToken} from "../../src/LaunchToken.sol";
import {Elysium} from "../../src/Elysium.sol";

/// V3 fork setup: real Elysium mainnet Uniswap v4, the live official MOPSY token as quote, the live shared
/// ProtocolFeeVault (treasury = Treasury Safe) and the live MOPSY/WHYPE pool for routing. Read-only fork: the V3
/// contracts exist only inside it. Nothing is broadcast.
abstract contract ForkBaseV3 is Test {
    /// After the official MOPSY launch (block 23,556,693) and the creator lock.
    uint256 constant FORK_BLOCK = 23_900_000;
    uint256 constant SUPPLY = 1_000_000_000 ether;
    // tick of (MOPSY per token) ~ 0.01: a 1B supply opens at ~10M MOPSY of market cap, like the bonding start.
    int24 constant START_TICK = -46_000;

    address constant MOPSY = 0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F;
    address constant FEE_VAULT = 0x2c354090d175b35871d32545E629306D95240E7b; // live, shared with V2
    address constant TREASURY_SAFE = 0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843;
    address constant OWNER_SAFE = 0x13734839c1EBbBe483cF725328517C3613260218;
    address constant V2_HOOK = 0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc;
    address constant TOKEN_LOCKER = 0x4189914ddb43e4C8377742aBF400ff7F2818C321;
    uint256 constant WINDOW_FLOOR = 5_000_000 ether; // the approved V3 claim window floor (owner, 2026-12-13)

    IPoolManager pm = IPoolManager(Elysium.POOL_MANAGER);
    IPositionManager posm = IPositionManager(Elysium.POSITION_MANAGER);
    IERC20 mopsy = IERC20(MOPSY);
    FairLaunchFactoryV3 factory;
    FairLaunchHook hook;
    SocialFeeVaultV3 social;
    ProtocolLPLocker locker;
    BondingCurveV3 bonding;
    PoolSwapTest router;

    address creator = makeAddr("creator");
    address feeRecipient = makeAddr("feeRecipient");
    address guardian = makeAddr("guardian");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address lpCollector = makeAddr("lpCollector");
    uint256 attesterKey = 0xA77E57;
    address attester = vm.addr(attesterKey);

    function setUp() public virtual {
        if (vm.envOr("FORK_LATEST", false)) vm.createSelectFork("elysium");
        else vm.createSelectFork("elysium", FORK_BLOCK);
        assertEq(block.chainid, Elysium.CHAIN_ID);
        assertEq(address(ProtocolFeeVault(FEE_VAULT).treasury()), TREASURY_SAFE);

        uint64 nonce = vm.getNonce(address(this));
        // social vault (nonce), hook CREATE2 (nonce + 1), factory (nonce + 2)
        address predicted = vm.computeCreateAddress(address(this), nonce + 2);
        bytes32 initHash = keccak256(
            abi.encodePacked(type(FairLaunchHook).creationCode, abi.encode(address(pm), predicted, MOPSY, FEE_VAULT))
        );
        (bytes32 salt, address hookAddr) = Elysium.mineSalt(address(this), initHash);
        social = new SocialFeeVaultV3(mopsy, WINDOW_FLOOR, predicted, hookAddr, OWNER_SAFE, attester, guardian);
        hook = new FairLaunchHook{salt: salt}(pm, predicted, MOPSY, FEE_VAULT);
        assertEq(address(hook), hookAddr);
        factory = new FairLaunchFactoryV3(
            OWNER_SAFE, pm, posm, IAllowanceTransfer(Elysium.PERMIT2), hook, social, lpCollector, TREASURY_SAFE
        );
        assertEq(address(factory), predicted);
        locker = factory.locker();
        bonding = factory.bonding();
        router = new PoolSwapTest(pm);
    }

    function _params() internal view returns (FairLaunchFactoryV3.LaunchParams memory p) {
        p.name = "V3 Test";
        p.symbol = "V3T";
        p.totalSupply = SUPPLY;
        p.quote = MOPSY;
        p.startTick = START_TICK;
        p.buyFeeBps = 200;
        p.sellFeeBps = 300;
        p.rewardBps = 5_000;
        p.feeRecipient = feeRecipient;
    }

    function _bondingParams() internal view returns (FairLaunchFactoryV3.LaunchParams memory p) {
        p = _params();
        p.startTick = 0;
    }

    function _fund(address to, uint256 amount) internal {
        deal(MOPSY, to, mopsy.balanceOf(to) + amount);
    }

    function _launch(FairLaunchFactoryV3.LaunchParams memory p)
        internal
        returns (uint256 id, LaunchToken t, uint256 bought)
    {
        if (p.buyAmount != 0) {
            _fund(creator, p.buyAmount);
            vm.prank(creator);
            mopsy.approve(address(factory), p.buyAmount);
        }
        vm.prank(creator);
        address a;
        (id, a, bought) = factory.launch(p);
        t = LaunchToken(a);
    }

    function _launchBonding(FairLaunchFactoryV3.LaunchParams memory p)
        internal
        returns (uint256 id, LaunchToken t, uint256 bought)
    {
        if (p.buyAmount != 0) {
            _fund(creator, p.buyAmount);
            vm.prank(creator);
            mopsy.approve(address(factory), p.buyAmount);
        }
        vm.prank(creator);
        address a;
        (id, a, bought) = factory.launchBonding(p);
        t = LaunchToken(a);
    }

    function _curveBuy(address who, address token, uint256 amount) internal returns (uint256 out) {
        _fund(who, amount);
        vm.startPrank(who);
        mopsy.approve(address(bonding), amount);
        out = bonding.buy(token, amount, 0, block.timestamp);
        vm.stopPrank();
    }

    function _curveSell(address who, address token, uint256 amount) internal returns (uint256 out) {
        vm.startPrank(who);
        IERC20(token).approve(address(bonding), amount);
        out = bonding.sell(token, amount, 0, block.timestamp);
        vm.stopPrank();
    }

    function _key(uint256 id) internal view returns (PoolKey memory key) {
        FairLaunchFactoryV3.Launch memory l = factory.getLaunch(id);
        bool tokenIs0 = l.token < l.quote;
        key = PoolKey(
            Currency.wrap(tokenIs0 ? l.token : l.quote),
            Currency.wrap(tokenIs0 ? l.quote : l.token),
            factory.LP_FEE(),
            factory.TICK_SPACING(),
            IHooks(address(hook))
        );
    }

    /// The live official MOPSY/WHYPE pool (V2 hook). MOPSY is currency0.
    function _mopsyKey() internal pure returns (PoolKey memory) {
        return PoolKey(Currency.wrap(MOPSY), Currency.wrap(Elysium.WHYPE), 10_000, 200, IHooks(V2_HOOK));
    }

    /// exactIn: amount < 0. Swaps a V3 pool directly through the PoolManager test router.
    function _swap(address who, uint256 id, bool buy, int256 amountSpecified) internal returns (BalanceDelta d) {
        FairLaunchFactoryV3.Launch memory l = factory.getLaunch(id);
        bool zeroForOne = buy == (l.quote < l.token);
        vm.startPrank(who);
        mopsy.approve(address(router), type(uint256).max);
        IERC20(l.token).approve(address(router), type(uint256).max);
        d = router.swap(
            _key(id),
            SwapParams(
                zeroForOne, amountSpecified, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        vm.stopPrank();
    }
}
