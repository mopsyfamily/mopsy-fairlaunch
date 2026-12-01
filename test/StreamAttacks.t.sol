// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {StreamQuote} from "./StreamInvariants.t.sol";

/// Targeted attacks on streamed holder rewards. This contract plays the hook (reward funder) and the pool.
contract StreamAttackTest is Test {
    LaunchToken t;
    StreamQuote q;
    address pool = makeAddr("pool");
    address honest = makeAddr("honest");
    address attacker = makeAddr("attacker");
    address lender = makeAddr("lender");
    uint256 constant SUPPLY = 1e27;
    uint256 D;

    function setUp() public {
        q = new StreamQuote();
        address[] memory ex = new address[](2);
        ex[0] = pool;
        ex[1] = address(this);
        t = new LaunchToken("T", "T", SUPPLY, pool, address(this), address(q), ex);
        D = t.REWARD_DURATION();
    }

    function distributeToken(address) external pure {
        revert("funded at once");
    }

    function _reward(uint256 a) internal {
        assertTrue(t.notifyReward(a));
        q.mint(address(t), a);
    }

    function _give(address to, uint256 amt) internal {
        vm.prank(pool);
        t.transfer(to, amt);
    }

    /// Borrow-and-hold: a borrower who holds B for d seconds of a fresh stream earns exactly the time-weighted
    /// share an honest holder of B would, R * d/D * B/(h+B), and nothing more; the honest holder gets the rest.
    function testFuzz_borrowAndHoldEarnsOnlyItsTimeWeightedShare(uint96 h, uint96 b, uint32 d, uint96 r) public {
        uint256 hb = bound(h, SUPPLY / 1e6, SUPPLY / 3);
        uint256 bb = bound(b, 1, SUPPLY / 3);
        uint256 dd = bound(d, 0, D);
        uint256 rr = bound(r, 1e6, 1e28);
        _give(honest, hb);
        _give(lender, bb);
        _reward(rr);
        vm.prank(lender);
        t.transfer(attacker, bb); // borrow
        vm.warp(vm.getBlockTimestamp() + dd);
        vm.prank(attacker);
        t.transfer(lender, bb); // repay
        vm.warp(vm.getBlockTimestamp() + D);
        uint256 expected = rr * dd * bb / (D * (hb + bb));
        uint256 tol = 4 + rr / 1e15;
        assertApproxEqAbs(t.claimable(attacker), expected, tol, "exactly the time-weighted share");
        assertApproxEqAbs(
            t.claimable(attacker) + t.claimable(honest) + t.claimable(lender), rr, tol, "everything paid out"
        );
    }

    /// Flash loans across blocks at the same timestamp (Elysium makes ~9 blocks a second, one-second timestamps):
    /// many blocks, no elapsed time, nothing earned.
    function test_sameTimestampAcrossBlocksEarnsNothing() public {
        _give(honest, SUPPLY / 100);
        _give(lender, SUPPLY / 2);
        _reward(100 ether);
        vm.warp(vm.getBlockTimestamp() + 10);
        vm.prank(lender);
        t.transfer(attacker, SUPPLY / 2);
        for (uint256 i; i < 8; ++i) {
            vm.roll(block.number + 1); // new block, same second
            _reward(1 ether);
        }
        vm.prank(attacker);
        t.transfer(lender, SUPPLY / 2);
        vm.warp(vm.getBlockTimestamp() + D);
        assertEq(t.claimable(attacker), 0);
    }

    /// RESIDUAL RISK (documented): whoever controls timestamps controls streaming speed. If the sequencer jumps the
    /// timestamp by J seconds between two blocks, a borrower holding across that boundary earns
    /// R * min(J, D)/D * B/(h+B). This test pins that behaviour; it is a sequencer-trust assumption, not a bug.
    function test_residual_sequencerTimestampJump() public {
        _give(honest, SUPPLY / 100);
        _give(lender, SUPPLY / 2);
        _reward(100 ether);
        vm.prank(lender);
        t.transfer(attacker, SUPPLY / 2);
        vm.warp(vm.getBlockTimestamp() + D); // one block, a full stream's worth of time
        vm.prank(attacker);
        t.transfer(lender, SUPPLY / 2);
        uint256 expected = uint256(100 ether) * 50 / 51; // B/(h+B) = 0.5/0.51 of the whole stream
        assertApproxEqAbs(t.claimable(attacker), expected, 10);
        emit log_named_uint(
            "borrower share of a stream after a full-duration timestamp jump (bps)",
            t.claimable(attacker) * 10_000 / 100 ether
        );
    }

    /// Repeated small rewards at random intervals: everything is paid out once the stream ends, minus dust.
    function testFuzz_manyRewardsConserved(uint256 seed) public {
        _give(honest, SUPPLY / 10);
        _give(attacker, SUPPLY / 30);
        uint256 paid;
        for (uint256 i; i < 200; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            uint256 a = seed % 1e20;
            _reward(a);
            paid += a;
            vm.warp(vm.getBlockTimestamp() + (seed >> 128) % 300);
            if (i % 7 == 0) {
                vm.prank(honest);
                t.transfer(attacker, (seed >> 64) % 1e21);
            }
        }
        vm.warp(vm.getBlockTimestamp() + D);
        uint256 owed = t.claimable(honest) + t.claimable(attacker);
        assertLe(owed, paid);
        assertApproxEqAbs(owed, paid, 400, "at most ~1 wei of dust per operation");
    }

    /// Dust accumulation over 1,000 operations with 1-wei rewards and tiny transfers: bounded, never negative.
    function test_dustOverAThousandOperations() public {
        _give(honest, SUPPLY / 7);
        _give(attacker, SUPPLY / 11);
        uint256 paid;
        for (uint256 i; i < 500; ++i) {
            _reward(1 + i % 3);
            paid += 1 + i % 3;
            vm.warp(vm.getBlockTimestamp() + 1 + i % 5);
            vm.prank(i % 2 == 0 ? honest : attacker);
            t.transfer(i % 2 == 0 ? attacker : honest, 1 + i);
        }
        vm.warp(vm.getBlockTimestamp() + D);
        uint256 owed = t.claimable(honest) + t.claimable(attacker);
        assertLe(owed, paid);
        emit log_named_uint("paid (wei)", paid);
        emit log_named_uint("dust after 1,000 operations (wei)", paid - owed);
        assertLe(paid - owed, 10, "measured: 1 wei");
    }

    /// Extremes: the largest rewards at the smallest eligible float, then a 30-year gap. No overflow, claims pay.
    function test_extremeValuesDoNotOverflow() public {
        _give(honest, SUPPLY / 1e6); // exactly the minimum eligible supply
        _reward(1e30);
        _reward(1e30);
        vm.warp(vm.getBlockTimestamp() + 30 * 365 days);
        _reward(1e30);
        vm.warp(vm.getBlockTimestamp() + D);
        uint256 c = t.claimable(honest);
        assertApproxEqAbs(c, 3e30, 1e12);
        vm.prank(honest);
        assertEq(t.claimRewards(), c);
    }

    /// Zero eligible supply for a long time in the middle of a stream: paused, then paid in full to the next holder.
    function test_zeroEligibleSupplyPausesWithoutLoss() public {
        _give(honest, SUPPLY / 10);
        _reward(60 ether);
        vm.warp(vm.getBlockTimestamp() + D / 3);
        uint256 b = t.balanceOf(honest);
        vm.prank(honest);
        t.transfer(pool, b);
        vm.warp(vm.getBlockTimestamp() + 365 days);
        _give(attacker, SUPPLY / 10);
        vm.warp(vm.getBlockTimestamp() + D);
        assertApproxEqAbs(t.claimable(honest), 20 ether, 2);
        assertApproxEqAbs(t.claimable(attacker), 40 ether, 2);
    }

    // ── F-01 (audit): a pause that outlasts periodFinish must not back-date the stream ──

    /// 20 of 60 streamed to `honest`, who then exits: eligible supply is 0 and 40 is left, paused, for `gap` seconds.
    function _pausedFor(uint256 gap) internal {
        _give(honest, SUPPLY / 10);
        _reward(60 ether);
        vm.warp(vm.getBlockTimestamp() + D / 3);
        vm.prank(honest);
        t.transfer(pool, SUPPLY / 10);
        vm.warp(vm.getBlockTimestamp() + gap);
    }

    /// Before the fix the entrant claimed the whole 40 in the same block, having held for 0 s.
    function test_F01_entryAfterLongPauseCapturesNothingInstantly() public {
        _pausedFor(2 * D);
        _give(attacker, SUPPLY / 1e6); // the minimum that un-pauses
        vm.prank(attacker);
        assertEq(t.claimRewards(), 0, "nothing for zero time held");
        // The remainder is not lost: it streams over the remaining 40 minutes to whoever holds through them.
        vm.warp(vm.getBlockTimestamp() + 2 * D / 3);
        assertApproxEqAbs(t.claimable(attacker), 40 ether, 2);
        assertApproxEqAbs(t.claimable(honest), 20 ether, 2);
    }

    /// Before the fix a same-timestamp borrow-and-repay kept the whole 40 as claimable.
    function test_F01_flashRoundTripAfterLongPauseGainsNothing() public {
        _pausedFor(2 * D);
        _give(attacker, SUPPLY / 5);
        vm.prank(attacker);
        t.transfer(pool, SUPPLY / 5);
        assertEq(t.claimable(attacker), 0);
        assertEq(t.periodFinish() - t.lastAccrual(), 2 * D / 3, "remaining duration kept, restarted");
    }

    /// Any pause length, entry size and holding time: an entrant earns exactly its time-weighted share of the
    /// remainder (nothing at all for 0 s), and honest + entrant never exceed what was paid in.
    function testFuzz_F01_pauseNeverBackdates(uint32 gap, uint96 entry, uint32 held) public {
        uint256 g = bound(gap, 0, 400 days);
        uint256 e = bound(entry, SUPPLY / 1e6, SUPPLY / 2);
        uint256 hd = bound(held, 0, 2 * D);
        _pausedFor(g);
        _give(attacker, e);
        assertEq(t.claimable(attacker), 0, "same timestamp");
        vm.warp(vm.getBlockTimestamp() + hd);
        uint256 remaining = 2 * D / 3;
        uint256 expected = 40 ether * (hd < remaining ? hd : remaining) / remaining;
        assertApproxEqAbs(t.claimable(attacker), expected, 4);
        assertLe(t.claimable(attacker) + t.claimable(honest), 60 ether);
    }
}
