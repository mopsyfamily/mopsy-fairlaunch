// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TokenLock, TokenLocker} from "../src/TokenLocker.sol";

contract MockToken is ERC20 {
    constructor(string memory n, string memory s) ERC20(n, s) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Burns 1% of every transfer.
contract FeeOnTransferToken is MockToken("Fee", "FEE") {
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 burn = value / 100;
            super._update(from, address(0), burn);
            value -= burn;
        }
        super._update(from, to, value);
    }
}

/// TokenLocker on its own, with plain ERC-20s. The fork tests lock real MOPSY launch tokens.
contract TokenLockerTest is Test {
    uint256 constant AMT = 1_000_000 ether;
    TokenLocker locker;
    MockToken token;
    address alice = makeAddr("alice"); // creates locks
    address bob = makeAddr("bob"); // beneficiary
    address eve = makeAddr("eve");

    function setUp() public {
        vm.warp(1_800_000_000);
        locker = new TokenLocker();
        token = new MockToken("Token", "TKN");
        token.mint(alice, 100 * AMT);
        vm.prank(alice);
        token.approve(address(locker), type(uint256).max);
    }

    function _lock(uint40 unlock) internal returns (uint256 id, TokenLock l) {
        vm.prank(alice);
        address a;
        (id, a) = locker.lockTokens(token, bob, AMT, unlock);
        l = TokenLock(a);
    }

    function _vest(uint40 s, uint40 c, uint40 e) internal returns (uint256 id, TokenLock l) {
        vm.prank(alice);
        address a;
        (id, a) = locker.createVesting(token, bob, AMT, s, c, e);
        l = TokenLock(a);
    }

    function test_tokenLock_fullFlow() public {
        uint40 unlock = uint40(block.timestamp + 30 days);
        (uint256 id, TokenLock l) = _lock(unlock);
        assertEq(locker.lockAddress(id), address(l));
        assertEq(address(l.token()), address(token));
        assertEq(l.creator(), alice);
        assertEq(l.beneficiary(), bob);
        assertEq(l.total(), AMT);
        assertEq(token.balanceOf(address(l)), AMT);
        assertEq(token.balanceOf(address(locker)), 0, "the locker itself never holds tokens");

        vm.warp(unlock - 1);
        assertEq(l.claimable(), 0);
        vm.prank(bob);
        vm.expectRevert(TokenLock.NothingToClaim.selector);
        l.claim();

        vm.warp(unlock);
        assertEq(l.claimable(), AMT);
        vm.prank(bob);
        assertEq(l.claim(), AMT);
        assertEq(token.balanceOf(bob), AMT);
        assertEq(l.total(), AMT, "total counts what was claimed");

        vm.prank(bob);
        vm.expectRevert(TokenLock.NothingToClaim.selector);
        l.claim();
    }

    function test_tokenLock_pastUnlockReverts() public {
        vm.prank(alice);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector);
        locker.lockTokens(token, bob, AMT, uint40(block.timestamp));
    }

    function test_maxLock() public {
        vm.startPrank(alice);
        locker.lockTokens(token, bob, AMT, uint40(block.timestamp + 1460 days));
        vm.expectRevert(TokenLocker.InvalidSchedule.selector);
        locker.lockTokens(token, bob, AMT, uint40(block.timestamp + 1460 days + 1));
        uint40 n = uint40(block.timestamp);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector);
        locker.createVesting(token, bob, AMT, n, n, n + 1460 days + 1);
        vm.stopPrank();
    }

    function test_create_zeroInputsRevert() public {
        uint40 u = uint40(block.timestamp + 1);
        vm.startPrank(alice);
        vm.expectRevert(TokenLocker.ZeroAddress.selector);
        locker.lockTokens(IERC20(address(0)), bob, AMT, u);
        vm.expectRevert(TokenLocker.ZeroAddress.selector);
        locker.lockTokens(token, address(0), AMT, u);
        vm.expectRevert(TokenLocker.ZeroAmount.selector);
        locker.lockTokens(token, bob, 0, u);
        vm.expectRevert(); // not a token contract
        locker.lockTokens(IERC20(makeAddr("notAToken")), bob, AMT, u);
        vm.stopPrank();
        assertEq(locker.lockCount(), 0);
    }

    function test_feeOnTransferToken_recordsReceived() public {
        FeeOnTransferToken fot = new FeeOnTransferToken();
        fot.mint(alice, AMT);
        vm.startPrank(alice);
        fot.approve(address(locker), AMT);
        vm.expectEmit(true, true, true, false);
        emit TokenLocker.LockCreated(0, address(fot), bob, address(0), alice, 0, 0, 0, 0);
        (, address a) = locker.lockTokens(fot, bob, AMT, uint40(block.timestamp + 1));
        vm.stopPrank();
        assertEq(TokenLock(a).total(), AMT - AMT / 100);
    }

    // ───────── vesting ─────────

    function test_vesting_linear() public {
        uint40 s = uint40(block.timestamp);
        (, TokenLock l) = _vest(s, s, s + 100 days);
        vm.warp(s + 25 days);
        assertEq(l.claimable(), AMT / 4);
        vm.prank(bob);
        l.claim();
        vm.warp(s + 50 days);
        assertEq(l.claimable(), AMT / 4);
        vm.warp(s + 200 days);
        assertEq(l.claimable(), AMT * 3 / 4);
        vm.prank(bob);
        l.claim();
        assertEq(token.balanceOf(bob), AMT);
    }

    function test_vesting_cliff() public {
        uint40 s = uint40(block.timestamp);
        (, TokenLock l) = _vest(s, s + 30 days, s + 120 days);
        vm.warp(s + 30 days - 1);
        assertEq(l.claimable(), 0);
        vm.warp(s + 30 days);
        assertEq(l.claimable(), AMT / 4);
        vm.warp(s + 120 days);
        assertEq(l.claimable(), AMT);
    }

    function test_vesting_futureStart() public {
        uint40 s = uint40(block.timestamp + 10 days);
        (, TokenLock l) = _vest(s, s, s + 10 days);
        assertEq(l.claimable(), 0);
        vm.warp(s + 5 days);
        assertEq(l.claimable(), AMT / 2);
    }

    function test_vesting_invalidSchedules() public {
        uint40 n = uint40(block.timestamp);
        vm.startPrank(alice);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector); // cliff < start
        locker.createVesting(token, bob, AMT, n + 10, n + 5, n + 20);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector); // cliff > end
        locker.createVesting(token, bob, AMT, n, n + 30, n + 20);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector); // start == end
        locker.createVesting(token, bob, AMT, n + 5, n + 5, n + 5);
        vm.expectRevert(TokenLocker.InvalidSchedule.selector); // fully in the past
        locker.createVesting(token, bob, AMT, n - 20, n - 20, n);
        vm.stopPrank();
    }

    /// Tokens sent straight to a lock after creation vest on the same schedule; nothing can take them out early.
    function test_topUpVestsOnSchedule() public {
        uint40 s = uint40(block.timestamp);
        (, TokenLock l) = _vest(s, s, s + 100 days);
        vm.prank(alice);
        token.transfer(address(l), AMT);
        assertEq(l.total(), 2 * AMT);
        vm.warp(s + 50 days);
        assertEq(l.claimable(), AMT);
    }

    // ───────── permissions / non-custodial ─────────

    function test_onlyBeneficiaryClaims() public {
        (, TokenLock l) = _lock(uint40(block.timestamp + 1));
        vm.warp(block.timestamp + 1);
        for (uint256 i; i < 3; ++i) {
            address who = [alice, eve, address(locker)][i];
            vm.prank(who);
            vm.expectRevert(TokenLock.NotBeneficiary.selector);
            l.claim();
        }
    }

    function test_sweepForwardsOtherTokensOnly() public {
        (, TokenLock l) = _lock(uint40(block.timestamp + 365 days));
        vm.expectRevert(TokenLock.LockedToken.selector);
        l.sweep(token);
        MockToken other = new MockToken("Other", "OTH");
        other.mint(address(l), 7 ether);
        vm.prank(eve); // anyone may forward; only the beneficiary receives
        assertEq(l.sweep(other), 7 ether);
        assertEq(other.balanceOf(bob), 7 ether);
        assertEq(token.balanceOf(address(l)), AMT);
    }

    function test_claimRewardsNeedsARewardToken() public {
        (, TokenLock l) = _lock(uint40(block.timestamp + 1));
        vm.expectRevert(); // a plain ERC-20 has no holder rewards
        l.claimRewards();
    }

    function test_unknownLockReverts() public {
        vm.expectRevert(TokenLocker.UnknownLock.selector);
        locker.lockAddress(0);
    }

    function test_indexes() public {
        (uint256 a,) = _lock(uint40(block.timestamp + 1));
        (uint256 b, TokenLock lb) = _vest(uint40(block.timestamp), uint40(block.timestamp), uint40(block.timestamp + 9));
        assertEq(locker.lockCount(), 2);
        assertEq(locker.locksOfBeneficiary(bob).length, 2);
        assertEq(locker.locksOfCreator(alice)[1], b);
        assertEq(locker.locksOfToken(address(token))[0], a);
        TokenLocker.LockInfo[] memory page = locker.getLocks(1, 10);
        assertEq(page.length, 1);
        assertEq(page[0].lock, address(lb));
        assertEq(page[0].beneficiary, bob);
        assertEq(page[0].total, AMT);
        assertEq(locker.getLocks(5, 10).length, 0);
    }

    // ───────── fuzz ─────────

    function testFuzz_vesting_boundedAndMonotonic(uint96 amount, uint32 cliffOff, uint32 dur, uint32 t1, uint32 t2)
        public
    {
        amount = uint96(bound(amount, 1, 1_000_000e18));
        dur = uint32(bound(dur, 1, 1460 days));
        cliffOff = uint32(bound(cliffOff, 0, dur));
        uint40 s = uint40(block.timestamp);
        vm.prank(alice);
        (, address a) = locker.createVesting(token, bob, amount, s, s + cliffOff, s + dur);
        TokenLock l = TokenLock(a);
        uint256 x = l.vestedAmount(s + uint256(t1));
        uint256 y = l.vestedAmount(s + uint256(t1) + t2);
        assertLe(x, y);
        assertLe(y, amount);
        assertEq(l.vestedAmount(s + dur), amount);
        if (cliffOff > 0) assertEq(l.vestedAmount(s + cliffOff - 1), 0);
    }

    function testFuzz_claimsNeverExceedAmount(uint32[5] memory steps) public {
        uint40 s = uint40(block.timestamp);
        (, TokenLock l) = _vest(s, s + 3 days, s + 90 days);
        uint256 total;
        for (uint256 i; i < steps.length; ++i) {
            vm.warp(block.timestamp + bound(steps[i], 0, 40 days));
            if (l.claimable() > 0) {
                vm.prank(bob);
                total += l.claim();
            }
        }
        assertLe(total, AMT);
        assertEq(total + token.balanceOf(address(l)), AMT);
    }
}
