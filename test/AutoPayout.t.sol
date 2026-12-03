// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {console} from "forge-std/console.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {ForkBase} from "./Base.t.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// Keeper-pushed holder rewards on the real Elysium deployment: holders receive WHYPE without claiming or signing.
contract AutoPayoutForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    address keeper = makeAddr("keeper");

    function _setup(uint256 holders) internal returns (uint256 id, LaunchToken t, address[] memory hs) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        (id, t) = _launch(p);
        hs = new address[](holders);
        _fundWhype(alice, 100 ether);
        _swap(alice, id, true, -20 ether);
        uint256 each = t.balanceOf(alice) / (holders + 1);
        for (uint256 i; i < holders; ++i) {
            hs[i] = address(uint160(0x10000 + i));
            vm.prank(alice);
            t.transfer(hs[i], each);
        }
        // Trading that pays the holders, then let the hour-long streams run out.
        _fundWhype(bob, 50 ether);
        for (uint256 i; i < 5; ++i) {
            _swap(bob, id, true, -5 ether);
            _swap(bob, id, false, -int256(t.balanceOf(bob)));
        }
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
    }

    function test_keeperPaysHoldersWithoutAnySignature() public {
        (uint256 id, LaunchToken t, address[] memory hs) = _setup(40);
        PoolId pid = factory.getLaunch(id).poolId;
        assertGt(hook.pendingHolderFees(pid), 0, "rewards still in the PoolManager: payout must pull them");
        uint256[] memory owed = new uint256[](hs.length);
        uint256 total;
        for (uint256 i; i < hs.length; ++i) {
            owed[i] = t.claimable(hs[i]);
            total += owed[i];
            assertGt(owed[i], 0);
        }
        vm.prank(keeper);
        uint256 paid = t.payout(hs, 0);
        assertEq(paid, total);
        for (uint256 i; i < hs.length; ++i) {
            assertEq(IERC20(WHYPE).balanceOf(hs[i]), owed[i], "paid straight to the holder");
            assertEq(t.claimable(hs[i]), 0);
            assertEq(t.claimedRewards(hs[i]), owed[i]);
        }
        assertEq(IERC20(WHYPE).balanceOf(keeper), 0, "the keeper gets nothing");
        // Run again at once: nothing left to pay, nothing paid twice.
        assertEq(t.payout(hs, 0), 0);
        // A manual claim after a payout returns nothing.
        vm.prank(hs[0]);
        assertEq(t.claimRewards(), 0);
    }

    function test_duplicatesDustAndExcludedAreSkipped() public {
        (uint256 id, LaunchToken t, address[] memory hs) = _setup(3);
        address[] memory list = new address[](7);
        (list[0], list[1], list[2], list[3]) = (hs[0], hs[0], hs[1], hs[2]);
        (list[4], list[5], list[6]) = (address(pm), address(factory.locker()), address(0));
        uint256 a0 = t.claimable(hs[0]);
        uint256 a1 = t.claimable(hs[1]);
        uint256 a2 = t.claimable(hs[2]);
        uint256 min = (a1 < a2 ? a1 : a2) + 1; // the smaller of hs[1], hs[2] is dust under this
        uint256 paid = t.payout(list, min);
        assertEq(IERC20(WHYPE).balanceOf(hs[0]), a0 >= min ? a0 : 0, "a repeated holder is paid once");
        assertEq(paid, (a0 >= min ? a0 : 0) + (a1 >= min ? a1 : 0) + (a2 >= min ? a2 : 0));
        assertEq(IERC20(WHYPE).balanceOf(address(pm)) > 0, true); // pool reserves untouched, not paid
        assertEq(t.claimedRewards(address(pm)), 0, "excluded addresses are never paid");
        id;
    }

    /// Time-weighting survives pushing: tokens bought just before a payout earn ~nothing from earlier fees.
    function test_justBoughtEarnsNothingFromPastFees() public {
        (uint256 id, LaunchToken t, address[] memory hs) = _setup(5);
        _fundWhype(eve, 20 ether);
        _swap(eve, id, true, -20 ether); // a large buy, its own fee streams from now
        address[] memory list = new address[](1);
        list[0] = eve;
        assertEq(t.payout(list, 0), 0, "nothing accrued yet");
        hs;
    }

    function test_launchWithoutRewardsRefuses() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 0;
        (, LaunchToken t) = _launch(p);
        vm.expectRevert(LaunchToken.RewardsDisabled.selector);
        t.payout(new address[](1), 0);
    }

    /// Gas per holder in a large batch (the keeper's sizing input). A holder's first payout writes two fresh slots
    /// (its WHYPE balance and claimedRewards); later payouts update warm ones.
    function test_gas_batchOf200() public {
        (uint256 id, LaunchToken t, address[] memory hs) = _setup(200);
        uint256 g = gasleft();
        t.payout(hs, 0);
        uint256 first = g - gasleft();
        for (uint256 i; i < 3; ++i) {
            _swap(bob, id, true, -5 ether);
            _swap(bob, id, false, -int256(t.balanceOf(bob)));
        }
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        g = gasleft();
        t.payout(hs, 0);
        uint256 again = g - gasleft();
        console.log("200 holders, first payout gas:", first, "per holder:", first / 200);
        console.log("200 holders, later payout gas:", again, "per holder:", again / 200);
        assertLt(first / 200, 65_000, "first payout per holder");
        assertLt(again / 200, 30_000, "later payouts per holder");
        assertLt(first, 15_000_000, "a 200-holder batch fits well within a block");
    }
}

contract BlockingQuote is ERC20 {
    address public blocked;

    constructor() ERC20("Q", "Q") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function block_(address a) external {
        blocked = a;
    }

    function _update(address from, address to, uint256 v) internal override {
        require(to != blocked, "blocked");
        super._update(from, to, v);
    }
}

/// A holder whose transfer fails is skipped and keeps its rewards; everyone else in the batch is still paid.
contract AutoPayoutUnitTest is Test {
    LaunchToken t;
    BlockingQuote q;
    address pool = makeAddr("pool");
    address a = makeAddr("a");
    address b = makeAddr("b");

    function distributeToken(address) external pure {}

    function setUp() public {
        q = new BlockingQuote();
        address[] memory ex = new address[](2);
        (ex[0], ex[1]) = (pool, address(this));
        t = new LaunchToken("T", "T", 1e27, pool, address(this), address(q), ex);
        vm.startPrank(pool);
        t.transfer(a, 1e26);
        t.transfer(b, 3e26);
        vm.stopPrank();
        q.mint(address(t), 4 ether);
        assertTrue(t.notifyReward(4 ether));
        vm.warp(block.timestamp + t.REWARD_DURATION());
    }

    function test_failedTransferIsSkippedAndKept() public {
        q.block_(b);
        uint256 owedA = t.claimable(a);
        uint256 owedB = t.claimable(b);
        address[] memory list = new address[](2);
        (list[0], list[1]) = (a, b);
        vm.expectEmit(address(t));
        emit LaunchToken.PayoutFailed(b, owedB);
        uint256 paid = t.payout(list, 0);
        assertEq(paid, owedA);
        assertEq(q.balanceOf(a), owedA);
        assertEq(t.claimable(b), owedB, "b keeps everything it is owed");
        assertEq(t.claimedRewards(b), 0);
        // Once unblocked, the next batch pays b.
        q.block_(address(0));
        assertEq(t.payout(list, 0), owedB);
        assertEq(q.balanceOf(b), owedB);
    }
}
