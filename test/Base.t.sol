// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {ProtocolFeeVault} from "../src/ProtocolFeeVault.sol";
import {ProtocolLPLocker} from "../src/ProtocolLPLocker.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

interface IWHYPE {
    function deposit() external payable;
}

/// Shared fork setup: real Elysium mainnet PoolManager, PositionManager, Permit2 and quote assets, pinned block.
/// Read-only fork; nothing is broadcast. Our contracts are deployed into the fork only.
abstract contract ForkBase is Test {
    uint256 constant FORK_BLOCK = 13_494_537;
    // tick of (quote per token) ~ 1e-8: 1B supply opens at ~10 quote of market cap.
    int24 constant START_TICK = -184_200;
    uint256 constant SUPPLY = 1_000_000_000 ether;

    IPoolManager pm = IPoolManager(Elysium.POOL_MANAGER);
    IPositionManager posm = IPositionManager(Elysium.POSITION_MANAGER);
    FairLaunchFactory factory;
    FairLaunchHook hook;
    ProtocolFeeVault feeVault;
    SocialFeeVault social;
    ProtocolLPLocker locker;
    PoolSwapTest router;

    address owner = makeAddr("owner");
    address creator = makeAddr("creator");
    address feeRecipient = makeAddr("feeRecipient");
    address treasury = makeAddr("treasury");
    address guardian = makeAddr("guardian"); // the Treasury Safe on mainnet
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address eve = makeAddr("eve");
    // v2 roles (placeholders): the LP Admin Wallet, the LP Recipient Wallet, and the social-claim attester key.
    address lpCollector = makeAddr("lpCollector");
    address lpRecipient = makeAddr("lpRecipient");
    uint256 attesterKey = 0xA77E57;
    address attester = vm.addr(attesterKey);

    function setUp() public virtual {
        // FORK_LATEST=true revalidates everything against current mainnet state instead of the pinned block.
        if (vm.envOr("FORK_LATEST", false)) vm.createSelectFork("elysium");
        else vm.createSelectFork("elysium", FORK_BLOCK);
        assertEq(block.chainid, Elysium.CHAIN_ID);
        feeVault = new ProtocolFeeVault(IERC20(Elysium.WHYPE), treasury);
        uint64 nonce = vm.getNonce(address(this));
        // social vault (nonce), hook CREATE2 (nonce + 1), factory (nonce + 2)
        address predicted = vm.computeCreateAddress(address(this), nonce + 2);
        bytes32 initHash = keccak256(
            abi.encodePacked(
                type(FairLaunchHook).creationCode, abi.encode(address(pm), predicted, Elysium.WHYPE, address(feeVault))
            )
        );
        (bytes32 salt, address hookAddr) = Elysium.mineSalt(address(this), initHash);
        social = new SocialFeeVault(IERC20(Elysium.WHYPE), predicted, hookAddr, owner, attester, guardian);
        hook = new FairLaunchHook{salt: salt}(pm, predicted, Elysium.WHYPE, address(feeVault));
        assertEq(address(hook), hookAddr);
        factory = new FairLaunchFactory(
            owner,
            pm,
            posm,
            IAllowanceTransfer(Elysium.PERMIT2),
            hook,
            Elysium.quoteAssets(),
            social,
            lpCollector,
            lpRecipient
        );
        assertEq(address(factory), predicted);
        locker = factory.locker();
        router = new PoolSwapTest(pm);
    }

    function _params(address quote) internal view returns (FairLaunchFactory.LaunchParams memory p) {
        p.name = "MOPSY Test";
        p.symbol = "MOPT";
        p.totalSupply = SUPPLY;
        p.quote = quote;
        p.startTick = START_TICK;
        p.buyFeeBps = 200;
        p.sellFeeBps = 300;
        p.rewardBps = 5_000;
        p.feeRecipient = feeRecipient;
    }

    function _launch(FairLaunchFactory.LaunchParams memory p) internal returns (uint256 id, LaunchToken t) {
        vm.prank(creator);
        address a;
        (id, a,) = factory.launch(p);
        t = LaunchToken(a);
    }

    /// Launch with the creator's initial buy of `value` HYPE (sent as msg.value). Returns the tokens it bought.
    function _launchBuy(FairLaunchFactory.LaunchParams memory p, uint256 value)
        internal
        returns (uint256 id, LaunchToken t, uint256 bought)
    {
        vm.deal(creator, creator.balance + value);
        vm.prank(creator);
        address a;
        (id, a, bought) = factory.launch{value: value}(p);
        t = LaunchToken(a);
    }

    /// Hook fees traders paid that are not paid out yet: this pool's creator side plus every pool's protocol part.
    /// Equals the whole hook fee only while a test trades a single pool between readings.
    function _fees(PoolId pid) internal view returns (uint256) {
        return hook.pendingFees(pid) + hook.pendingProtocol();
    }

    function _key(uint256 id) internal view returns (PoolKey memory key) {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        bool tokenIs0 = l.token < l.quote;
        key = PoolKey(
            Currency.wrap(tokenIs0 ? l.token : l.quote),
            Currency.wrap(tokenIs0 ? l.quote : l.token),
            factory.LP_FEE(),
            factory.TICK_SPACING(),
            IHooks(address(hook))
        );
    }

    /// The Admin Wallet collects one launch's LP fees; they go to the Recipient Wallet.
    function _collect(uint256 positionId) internal {
        uint256[] memory ids = new uint256[](1);
        ids[0] = positionId;
        vm.prank(lpCollector);
        locker.collectFees(ids);
    }

    function _fundWhype(address to, uint256 amount) internal {
        vm.deal(to, amount);
        vm.prank(to);
        IWHYPE(Elysium.WHYPE).deposit{value: amount}();
    }

    /// exactIn: amount < 0. Returns the caller's balance delta. No price limit.
    function _swap(address who, uint256 id, bool buy, int256 amountSpecified) internal returns (BalanceDelta d) {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        bool zeroForOne = buy == (l.quote < l.token); // buying sends quote in
        return
            _swapAt(
                who, id, buy, amountSpecified, zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            );
    }

    function _swapAt(address who, uint256 id, bool buy, int256 amountSpecified, uint160 limit)
        internal
        returns (BalanceDelta d)
    {
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        bool zeroForOne = buy == (l.quote < l.token);
        vm.startPrank(who);
        IERC20(l.quote).approve(address(router), type(uint256).max);
        IERC20(l.token).approve(address(router), type(uint256).max);
        d = router.swap(
            _key(id), SwapParams(zeroForOne, amountSpecified, limit), PoolSwapTest.TestSettings(false, false), ""
        );
        vm.stopPrank();
    }

    /// External wrapper so tests can try/catch a swap.
    function swapExt(address who, uint256 id, bool buy, int256 amountSpecified, uint160 limit)
        external
        returns (BalanceDelta)
    {
        return _swapAt(who, id, buy, amountSpecified, limit);
    }

    /// The exact revert the PoolManager raises when the hook rejects a partial fill.
    function _partialFillErr() internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            IHooks.afterSwap.selector,
            abi.encodeWithSelector(FairLaunchHook.PartialFill.selector),
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }
}
