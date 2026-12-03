// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LaunchToken} from "../src/LaunchToken.sol";

contract StreamQuote is ERC20 {
    constructor() ERC20("Q", "Q") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// Plays the hook (reward funder) and drives random adversarial sequences against a real LaunchToken.
contract StreamHandler is Test {
    LaunchToken public t;
    StreamQuote public q;
    address public pool = makeAddr("pool"); // excluded, like the PoolManager
    address[4] public actors = [makeAddr("a0"), makeAddr("a1"), makeAddr("a2"), makeAddr("lender")];

    uint256 public paid; // every reward the token accepted (funded at once, as distribute would)
    uint256 public ops; // state-changing calls, for the rounding-dust bound
    uint256 public roundTripGain; // what flash-style borrowers gained (must stay 0)
    uint256 public zeroHoldGain; // what brand-new holders were owed at the moment they entered (must stay 0)
    uint256 public maxJump;

    constructor() {
        q = new StreamQuote();
        address[] memory ex = new address[](2);
        ex[0] = pool;
        ex[1] = address(this);
        t = new LaunchToken("T", "T", 1e27, pool, address(this), address(q), ex);
    }

    function distributeToken(address) external pure {
        revert("rewards are funded at once here");
    }

    function _actor(uint256 i) internal view returns (address) {
        return actors[i % actors.length];
    }

    // ── actions ──

    function buy(uint256 who, uint256 amt) external {
        amt = bound(amt, 0, t.balanceOf(pool) / 100);
        vm.prank(pool);
        t.transfer(_actor(who), amt);
        ops++;
    }

    function sell(uint256 who, uint256 frac) external {
        address a = _actor(who);
        uint256 amt = t.balanceOf(a) * bound(frac, 0, 100) / 100;
        vm.prank(a);
        t.transfer(pool, amt);
        ops++;
    }

    function transfer(uint256 from, uint256 to, uint256 amt) external {
        address a = _actor(from);
        amt = bound(amt, 0, t.balanceOf(a));
        vm.prank(a);
        t.transfer(_actor(to), amt);
        ops++;
    }

    function reward(uint256 amt) external {
        amt = bound(amt, 0, 1e30);
        if (t.notifyReward(amt)) {
            q.mint(address(t), amt);
            paid += amt;
        }
        ops++;
    }

    /// 0 s (same block or same second) up to ~30 years in one step: timestamps can stall or jump.
    function warp(uint256 dt) external {
        uint256 r = dt % 10;
        dt = r < 3 ? 0 : r < 8 ? bound(dt, 1, 2 * t.REWARD_DURATION()) : bound(dt, 1, 1e9);
        if (dt > maxJump) maxJump = dt;
        vm.warp(vm.getBlockTimestamp() + dt);
    }

    function claim(uint256 who) external {
        address a = _actor(who);
        vm.prank(a);
        t.claimRewards();
        ops++;
    }

    /// A flash-style borrow at one timestamp: borrow from the lender, pay a fee (reward), repay. The borrower must
    /// gain nothing, even counting the reward its own fee paid in.
    function borrowRoundTrip(uint256 borrower, uint256 amt, uint256 fee) external {
        address b = _actor(borrower % 3);
        address lender = actors[3];
        amt = bound(amt, 0, t.balanceOf(lender));
        uint256 before = t.claimable(b);
        vm.prank(lender);
        t.transfer(b, amt);
        fee = bound(fee, 0, 1e30);
        if (t.notifyReward(fee)) {
            q.mint(address(t), fee);
            paid += fee;
        }
        vm.prank(b);
        t.transfer(lender, amt);
        uint256 afterward = t.claimable(b);
        if (afterward > before) roundTripGain += afterward - before;
        ops += 3;
    }

    /// Everyone sells to the pool: eligible supply drops to 0 and the stream pauses (F-01 territory).
    function exitAll() external {
        for (uint256 i; i < actors.length; ++i) {
            uint256 bal = t.balanceOf(actors[i]);
            vm.prank(actors[i]);
            t.transfer(pool, bal);
        }
        ops += actors.length;
    }

    /// A brand-new address enters and its claimable is read at the same timestamp: it held for 0 s, so it must
    /// be owed nothing, whatever pause or gap came before.
    function freshEntrant(uint256 amt) external {
        address n = address(uint160(0xF00000 + ops));
        amt = bound(amt, 0, t.balanceOf(pool) / 10);
        vm.prank(pool);
        t.transfer(n, amt);
        zeroHoldGain += t.claimable(n);
        vm.prank(n);
        t.transfer(pool, amt); // leave again so the actor set stays fixed for the sums below
        zeroHoldGain += t.claimable(n);
        ops += 2;
    }

    // ── views for the invariants ──

    function owed() public view returns (uint256 sum) {
        for (uint256 i; i < actors.length; ++i) sum += t.claimable(actors[i]) + t.claimedRewards(actors[i]);
    }

    function outstanding() public view returns (uint256 sum) {
        for (uint256 i; i < actors.length; ++i) sum += t.claimable(actors[i]);
    }

    /// What has not streamed yet, computed independently of the token's own accounting.
    function unstreamed() public view returns (uint256) {
        uint256 pf = t.periodFinish();
        uint256 rate = t.rewardRateMag();
        uint256 eligible = t.eligibleSupply();
        bool live = eligible != 0 && eligible >= t.totalSupply() / 1e6;
        uint256 from = live ? (block.timestamp < pf ? block.timestamp : pf) : t.lastAccrual(); // frozen while paused
        return from >= pf ? 0 : (pf - from) * rate / 2 ** 128;
    }
}

/// Invariants of streamed holder rewards under random adversarial sequences.
contract StreamInvariantTest is Test {
    StreamHandler h;

    function setUp() public {
        h = new StreamHandler();
        targetContract(address(h));
    }

    /// Conservation: holders are never owed more than was paid in.
    function invariant_neverOwedMoreThanPaid() public view {
        assertLe(h.owed(), h.paid());
    }

    /// Solvency: the token always holds enough of the reward asset to pay every outstanding claim.
    function invariant_solvent() public view {
        assertGe(h.q().balanceOf(address(h.t())), h.outstanding());
    }

    /// Nothing is lost: paid = owed + still streaming, up to rounding dust (< a few wei per operation).
    function invariant_paidIsOwedPlusUnstreamed() public view {
        uint256 accounted = h.owed() + h.unstreamed();
        uint256 dust = 8 * (h.ops() + 1);
        assertApproxEqAbs(h.paid(), accounted, dust);
    }

    /// Flash-style borrowing never gains anything.
    function invariant_roundTripBorrowersGainNothing() public view {
        assertEq(h.roundTripGain(), 0);
    }

    /// Holding for zero time earns nothing, including right after a pause that outlasted the stream (F-01).
    function invariant_zeroHoldEarnsNothing() public view {
        assertEq(h.zeroHoldGain(), 0);
    }
}
