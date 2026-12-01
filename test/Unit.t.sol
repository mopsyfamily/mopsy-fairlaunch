// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {VestingVault} from "../src/VestingVault.sol";

contract MockQuote is ERC20 {
    constructor() ERC20("Q", "Q") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// Offline: reward accounting and vesting math. This contract plays the hook (reward funder) and the pool.
contract LaunchTokenTest is Test {
    LaunchToken t;
    MockQuote q;
    address pool = makeAddr("pool");
    address[3] holders = [makeAddr("h0"), makeAddr("h1"), makeAddr("h2")];
    uint256 constant SUPPLY = 1e27;

    function setUp() public {
        q = new MockQuote();
        address[] memory ex = new address[](2);
        ex[0] = pool;
        ex[1] = address(this);
        t = new LaunchToken("T", "T", SUPPLY, pool, address(this), address(q), ex);
    }

    function _reward(uint256 a) internal returns (bool ok) {
        ok = t.notifyReward(a);
        if (ok) q.mint(address(t), a); // the real hook pays in on distribute; here immediately
    }

    /// Let the current stream run to its end.
    function _streamOut() internal {
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
    }

    /// Called by claimRewards only if the token lacks funds; never needed here because _reward pays in at once.
    function distributeToken(address) external pure {
        revert("unexpected pull");
    }

    function test_onlyHookFunds() public {
        vm.prank(holders[0]);
        vm.expectRevert(LaunchToken.OnlyHook.selector);
        t.notifyReward(1);
    }

    function test_rewardsRefusedWithoutEligibleSupply() public {
        assertFalse(_reward(1 ether), "nobody eligible");
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 1e6 - 1);
        assertFalse(_reward(1 ether), "below 1e-6 of supply");
        vm.prank(pool);
        t.transfer(holders[0], 1);
        assertTrue(_reward(1 ether));
        assertEq(t.claimable(holders[0]), 0, "streamed, not credited at once");
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[0]), 1 ether, 1, "no stored pot: only the accepted reward");
        assertEq(t.totalRewardsReceived(), 1 ether);
        assertEq(t.claimable(pool), 0);
    }

    function test_selfTransferAndZeroTransferNeutral() public {
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 4);
        _reward(5 ether);
        uint256 c = t.claimable(holders[0]);
        vm.startPrank(holders[0]);
        t.transfer(holders[0], SUPPLY / 8);
        t.transfer(holders[1], 0);
        vm.stopPrank();
        assertEq(t.claimable(holders[0]), c);
        assertEq(t.claimable(holders[1]), 0);
    }

    /// Joining after a stream has paid out earns none of it; leaving to an excluded address keeps what was earned.
    function test_rewardsFollowHoldingTime() public {
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 10);
        _reward(10 ether);
        _streamOut();
        vm.prank(pool);
        t.transfer(holders[1], SUPPLY / 10);
        assertEq(t.claimable(holders[1]), 0, "late joiner gets nothing from earlier rewards");
        _reward(10 ether);
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[0]), 15 ether, 2);
        assertApproxEqAbs(t.claimable(holders[1]), 5 ether, 2);
        uint256 b = t.balanceOf(holders[0]);
        vm.prank(holders[0]);
        t.transfer(pool, b); // sell everything
        _reward(10 ether);
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[0]), 15 ether, 2, "earned rewards kept, no new accrual");
        assertApproxEqAbs(t.claimable(holders[1]), 15 ether, 2);
    }

    /// A stream pays each holder in proportion to balance x time held while it runs.
    function test_streamPaysByTimeHeld() public {
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 10);
        _reward(10 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION() / 2);
        assertApproxEqAbs(t.claimable(holders[0]), 5 ether, 2, "half the stream so far");
        vm.prank(pool);
        t.transfer(holders[1], SUPPLY / 10); // equal balance for the second half
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[0]), 7.5 ether, 2);
        assertApproxEqAbs(t.claimable(holders[1]), 2.5 ether, 2);
    }

    /// Holding for zero time earns nothing: tokens borrowed and returned at the same timestamp (any flash loan,
    /// from any lender) capture none of the stream, however large the borrow.
    function test_zeroTimeHoldingEarnsNothing() public {
        address lender = holders[2];
        address borrower = makeAddr("borrower");
        vm.startPrank(pool);
        t.transfer(holders[0], SUPPLY / 100);
        t.transfer(lender, SUPPLY / 2);
        vm.stopPrank();
        _reward(10 ether);
        vm.warp(vm.getBlockTimestamp() + 60);
        vm.prank(lender);
        t.transfer(borrower, SUPPLY / 2); // borrow
        _reward(10 ether); // the borrower's own trade pays a fee here
        vm.prank(borrower);
        t.transfer(lender, SUPPLY / 2); // repay, same timestamp
        _streamOut();
        assertEq(t.claimable(borrower), 0, "zero-time holding earns nothing");
        assertApproxEqAbs(
            t.claimable(holders[0]) + t.claimable(lender), 20 ether, 4, "everything goes to the real holders"
        );
    }

    /// With nobody eligible the stream pauses instead of losing rewards; it resumes when someone holds again.
    function test_streamPausesWhileNobodyHolds() public {
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 10);
        _reward(10 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION() / 2);
        uint256 b = t.balanceOf(holders[0]);
        vm.prank(holders[0]);
        t.transfer(pool, b); // everyone sold
        assertApproxEqAbs(t.claimable(holders[0]), 5 ether, 2, "earned while holding");
        vm.warp(vm.getBlockTimestamp() + 10 * t.REWARD_DURATION()); // long pause
        vm.prank(pool);
        t.transfer(holders[1], SUPPLY / 10); // someone holds again
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[1]), 5 ether, 2, "the paused half is paid to the next holder");
        assertApproxEqAbs(t.claimable(holders[0]) + t.claimable(holders[1]), 10 ether, 4, "nothing lost");
    }

    /// Gas of a transfer must not depend much on how much time has passed: a wallet estimates in one block and the
    /// transaction runs in a later one. Before the stream state was initialised non-zero, the first settlement after
    /// a reward paid a zero -> non-zero write (~20k gas more than estimated) and buys ran out of gas.
    function test_transferGasBarelyDependsOnElapsedTime() public {
        vm.startPrank(pool);
        t.transfer(holders[0], SUPPLY / 10);
        t.transfer(holders[1], SUPPLY / 10);
        vm.stopPrank();
        _reward(10 ether);
        uint256 snap = vm.snapshotState();
        uint256 atEstimate = _transferGas(); // same second as the reward: nothing to settle
        vm.revertToState(snap);
        vm.warp(vm.getBlockTimestamp() + 1);
        uint256 later = _transferGas(); // one second later: the stream settles
        emit log_named_uint("transfer gas, same second", atEstimate);
        emit log_named_uint("transfer gas, 1 s later", later);
        // Measured: +12,281 with the non-zero initialisation, +69,181 without it. The app adds 25% + 25,000 headroom.
        assertLt(later - atEstimate, 15_000, "elapsed time adds little gas");
    }

    function _transferGas() internal returns (uint256 used) {
        vm.prank(holders[0]);
        uint256 g = gasleft();
        t.transfer(holders[2], 1 ether);
        used = g - gasleft();
    }

    /// A new reward rolls whatever is still unstreamed into a fresh stream of REWARD_DURATION.
    function test_newRewardRollsUnstreamedIntoStream() public {
        vm.prank(pool);
        t.transfer(holders[0], SUPPLY / 10);
        _reward(10 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION() / 2);
        _reward(10 ether);
        assertEq(t.periodFinish(), block.timestamp + t.REWARD_DURATION(), "stream extended");
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION() / 2);
        assertApproxEqAbs(t.claimable(holders[0]), 5 ether + 7.5 ether, 2, "5 streamed, then half of 15");
        _streamOut();
        assertApproxEqAbs(t.claimable(holders[0]), 20 ether, 2);
    }

    /// Random transfers, rewards and waits: holders never get more than was paid in, and lose at most dust once
    /// the streams have run out. holders[2] never moves, so some supply is always eligible.
    function testFuzz_rewardConservation(uint256[12] memory moves, uint96[6] memory rewards) public {
        vm.startPrank(pool);
        for (uint256 i; i < 3; ++i) t.transfer(holders[i], SUPPLY / 10);
        vm.stopPrank();
        uint256 paid;
        for (uint256 i; i < 12; ++i) {
            vm.warp(vm.getBlockTimestamp() + bound(moves[i] >> 200, 0, 2 * t.REWARD_DURATION()));
            address from = holders[moves[i] % 2];
            address to = (moves[i] >> 8) % 4 == 3 ? pool : holders[(moves[i] >> 8) % 3];
            uint256 amt = bound(moves[i] >> 16, 0, t.balanceOf(from));
            vm.prank(from);
            t.transfer(to, amt);
            if (i % 2 == 0) {
                uint256 r = rewards[i / 2];
                if (_reward(r)) paid += r;
            }
            if (i == 6) {
                vm.prank(holders[1]);
                t.claimRewards();
            }
        }
        _streamOut();
        uint256 owed;
        for (uint256 i; i < 3; ++i) owed += t.claimable(holders[i]) + t.claimedRewards(holders[i]);
        assertLe(owed, paid);
        assertApproxEqAbs(owed, paid, 40);
        for (uint256 i; i < 3; ++i) {
            vm.prank(holders[i]);
            t.claimRewards();
        }
        assertLe(q.balanceOf(holders[0]) + q.balanceOf(holders[1]) + q.balanceOf(holders[2]), paid);
    }

    function test_supplyIsFixed() public view {
        assertEq(t.totalSupply(), SUPPLY);
        assertEq(t.excludedSupply(), SUPPLY);
    }
}

contract VestingVaultTest is Test {
    VestingVault v;
    MockQuote tok;
    address bene = makeAddr("bene");

    function setUp() public {
        v = new VestingVault();
        tok = new MockQuote();
    }

    function test_onlyFactory() public {
        vm.prank(bene);
        vm.expectRevert(VestingVault.OnlyFactory.selector);
        v.create(address(tok), bene, 1, 1, 1);
    }

    function testFuzz_linearAfterCliff(uint32 cliff, uint32 dur, uint32 at, uint128 total) public {
        vm.assume(uint256(cliff) + dur > 0);
        tok.mint(address(v), total);
        uint64 c = uint64(block.timestamp) + cliff;
        uint64 e = c + dur;
        v.create(address(tok), bene, total, c, e);
        vm.warp(vm.getBlockTimestamp() + at);
        uint256 expected =
            block.timestamp < c ? 0 : block.timestamp >= e ? total : uint256(total) * (block.timestamp - c) / dur;
        assertEq(v.vested(0), expected);
        vm.prank(makeAddr("anyone"));
        v.release(0);
        assertEq(tok.balanceOf(bene), expected);
        vm.warp(uint256(e) + 1);
        v.release(0);
        assertEq(tok.balanceOf(bene), total);
        assertEq(v.release(0), 0);
    }
}
