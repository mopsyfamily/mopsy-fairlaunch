// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";

contract MockWhype is ERC20("Wrapped HYPE", "WHYPE") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// The social vault's limits on attester trust, in isolation: this test plays the factory and the hook, so balances of
/// any size are cheap. What it proves: rotation is delayed and vetoable, the guardian alone resumes claims, outflow is
/// bounded in every rolling 24 hours whatever happens in between, and partial claims never pay twice.
/// What it cannot prove away: a stolen attester key still takes up to one window's budget before a pause.
contract SocialFeeVaultLimitsTest is Test {
    uint8 constant GH = 1;
    MockWhype whype;
    SocialFeeVault vault;
    address owner = makeAddr("owner");
    address guardian = makeAddr("guardian");
    uint256 attesterKey = 0xA77E57;
    address attester;
    address eve = makeAddr("eve");
    uint64 nextUid = 1;

    function setUp() public {
        vm.warp(1_800_000_000);
        attester = vm.addr(attesterKey);
        whype = new MockWhype();
        vault = new SocialFeeVault(IERC20(address(whype)), address(this), address(this), owner, attester, guardian);
    }

    // ───────────────────────── helpers ─────────────────────────

    /// A new GitHub account owed `amount`, credited exactly as the hook does (transfer, then credit).
    function _account(uint256 amount) internal returns (uint64 uid) {
        uid = nextUid++;
        PoolId pid = PoolId.wrap(bytes32(uint256(uid)));
        vault.bind(pid, GH, uid);
        whype.mint(address(vault), amount);
        vault.credit(pid, amount);
    }

    function _credit(uint64 uid, uint256 amount) internal {
        whype.mint(address(vault), amount);
        vault.credit(PoolId.wrap(bytes32(uint256(uid))), amount);
    }

    function _sig(uint256 key, uint64 uid, address to) internal view returns (uint64 d, bytes memory sig) {
        (,, uint64 nonce) = vault.account(GH, uid);
        d = uint64(vm.getBlockTimestamp() + 10 minutes);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, vault.claimDigest(GH, uid, to, nonce, d));
        sig = abi.encodePacked(r, s, v);
    }

    function _claim(uint256 key, uint64 uid, address to) internal returns (uint256) {
        (uint64 d, bytes memory sig) = _sig(key, uid, to);
        vm.prank(to);
        return vault.claim(GH, uid, d, sig);
    }

    function _warp(uint256 by) internal {
        vm.warp(vm.getBlockTimestamp() + by);
    }

    // ───────────────────────── normal claims ─────────────────────────

    function test_smallClaimPaysEverythingInOneTransaction() public {
        uint64 dev = _account(3 ether); // below the 10 WHYPE floor: paid in full
        assertEq(vault.claimableNow(GH, dev), 3 ether);
        assertEq(_claim(attesterKey, dev, address(0xB0B)), 3 ether);
        assertEq(whype.balanceOf(address(0xB0B)), 3 ether);
        assertEq(vault.totalOwed(), 0);
    }

    function test_budget_isTwentyPercentOrTheFloor() public {
        _account(30 ether); // 20% = 6 < floor 10
        assertEq(vault.available(), 10 ether);
        _account(70 ether); // owed 100: 20% = 20
        assertEq(vault.available(), 20 ether);
        // The floor is capped by what is owed: a fresh vault owing 4 has 4 to give, not 10.
        SocialFeeVault small =
            new SocialFeeVault(IERC20(address(whype)), address(this), address(this), owner, attester, guardian);
        small.bind(PoolId.wrap(bytes32(uint256(999))), GH, 999);
        whype.mint(address(small), 4 ether);
        small.credit(PoolId.wrap(bytes32(uint256(999))), 4 ether);
        assertEq(small.available(), 4 ether);
    }

    // ───────────────────────── partial claims ─────────────────────────

    function test_partialClaim_keepsTheRestAndNeverPaysTwice() public {
        uint64 whale = _account(1_000 ether); // budget 200 per 24h
        address to = address(0xB0B);
        (uint64 d, bytes memory sig) = _sig(attesterKey, whale, to);
        vm.prank(to);
        assertEq(vault.claim(GH, whale, d, sig), 200 ether, "pays what fits");
        (uint256 accrued, uint256 claimed, uint64 nonce) = vault.account(GH, whale);
        assertEq(accrued - claimed, 800 ether, "the rest stays owed");
        assertEq(nonce, 1, "the authorization is spent");
        // The same authorization can never pay again: its nonce is spent (checked before the limit).
        vm.prank(to);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        vault.claim(GH, whale, d, sig);
        // Each new authorization pays the next part; in total exactly what was owed, once.
        uint256 total = 200 ether;
        for (uint256 i; i < 40 && vault.claimable(GH, whale) > 0; ++i) {
            _warp(24 hours);
            total += _claim(attesterKey, whale, to);
        }
        assertEq(total, 1_000 ether);
        assertEq(whype.balanceOf(to), 1_000 ether);
        assertEq(vault.claimable(GH, whale), 0);
        assertEq(vault.totalOwed(), 0);
        assertEq(whype.balanceOf(address(vault)), 0);
    }

    function test_concurrentClaims_shareTheBudgetAndTheLastWaits() public {
        uint64 a = _account(60 ether);
        uint64 b = _account(60 ether);
        uint64 c = _account(80 ether); // owed 200: budget 40
        assertEq(_claim(attesterKey, a, address(0xA)), 40 ether, "first takes the whole budget");
        // Same block: nothing left. The refused claim spends no nonce, so its owner simply retries later.
        (uint64 d, bytes memory sig) = _sig(attesterKey, b, address(0xB));
        vm.prank(address(0xB));
        vm.expectRevert(SocialFeeVault.ClaimLimit.selector);
        vault.claim(GH, b, d, sig);
        (,, uint64 nonce) = vault.account(GH, b);
        assertEq(nonce, 0);
        _warp(5 minutes);
        vm.prank(address(0xB));
        vm.expectRevert(SocialFeeVault.ClaimLimit.selector);
        vault.claim(GH, b, d, sig); // still inside the same 24h
        _warp(24 hours);
        assertEq(_claim(attesterKey, b, address(0xB)), 32 ether, "20% of (owed 160 + paid 0)");
        assertEq(vault.claimable(GH, c), 80 ether, "untouched");
    }

    // ───────────────────────── window: no double drain, no resets ─────────────────────────

    function test_window_noDoubleDrainAcrossTheBoundary() public {
        uint64 whale = _account(1_000 ether);
        _warp(24 hours - 1); // the very end of a would-be fixed day
        assertEq(_claim(attesterKey, whale, eve), 200 ether);
        _warp(2); // a fixed-window design would reset here
        assertEq(vault.available(), 0, "rolling: the last 24h already paid the budget");
        _warp(24 hours - 3);
        assertEq(vault.available(), 0, "one second before the claim leaves the window");
        _warp(1);
        assertEq(vault.available(), 160 ether, "then 20% of what is still owed");
    }

    function test_window_rollingSumIsExact() public {
        uint64 whale = _account(1_000 ether); // budget 200
        assertEq(_claim(attesterKey, whale, eve), 200 ether); // t0
        _warp(12 hours);
        assertEq(vault.available(), 0);
        _warp(12 hours); // t0 + 24h: the t0 claim leaves the window
        // base = owed 800 + paid in window 0 → 160
        assertEq(_claim(attesterKey, whale, eve), 160 ether); // t1
        _warp(23 hours);
        assertEq(vault.available(), 0, "t1 still in the window");
        assertEq(vault.paidInWindow(), 160 ether);
    }

    function test_window_donationsDoNotRaiseTheBudget() public {
        _account(100 ether);
        uint256 before = vault.available();
        whype.mint(address(vault), 10_000 ether); // a direct transfer: not owed to anyone
        assertEq(vault.available(), before);
        assertEq(vault.totalOwed(), 100 ether);
    }

    function test_window_pauseRotationAndGuardianChangesDoNotReset() public {
        uint64 whale = _account(1_000 ether);
        assertEq(_claim(attesterKey, whale, eve), 200 ether);
        vm.prank(guardian);
        vault.pauseClaims();
        vm.prank(guardian);
        vault.resumeClaims();
        assertEq(vault.available(), 0, "pause and resume");
        (address next, uint256 nextKey) = makeAddrAndKey("next");
        vm.prank(owner);
        vault.proposeAttester(next);
        _warp(12 hours);
        assertEq(vault.available(), 0);
        address g2 = makeAddr("guardian-2");
        vm.prank(guardian);
        vault.setGuardian(g2);
        assertEq(vault.available(), 0, "guardian handover");
        _warp(36 hours);
        vm.prank(owner);
        vault.acceptAttester();
        // 48h after the claim it has left the window; the new key gets a fresh 20% of what is still owed, no more.
        assertEq(vault.available(), 160 ether);
        assertEq(_claim(nextKey, whale, eve), 160 ether);
        assertEq(vault.available(), 0, "rotation did not reset the window");
    }

    // ───────────────────────── compromised attester ─────────────────────────

    function test_compromisedAttester_boundedThenPausedThenRecovered() public {
        uint64[] memory victims = new uint64[](10);
        for (uint256 i; i < 10; ++i) {
            victims[i] = _account(100 ether); // owed 1,000 in total
        }
        // The thief holds the attester key and tries every account in a row.
        uint256 stolen;
        for (uint256 i; i < 10; ++i) {
            (uint64 d, bytes memory sig) = _sig(attesterKey, victims[i], eve);
            vm.prank(eve);
            try vault.claim(GH, victims[i], d, sig) returns (uint256 got) {
                stolen += got;
            } catch {}
        }
        assertEq(stolen, 200 ether, "at most one window's budget: 20%");
        assertEq(whype.balanceOf(eve), 200 ether);
        // The guardian pauses at once. The owner cannot undo that.
        vm.prank(guardian);
        vault.pauseClaims();
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.OnlyGuardian.selector);
        vault.resumeClaims();
        // Later windows: nothing more, whatever the thief signs.
        _warp(24 hours);
        (uint64 d2, bytes memory sig2) = _sig(attesterKey, victims[9], eve);
        vm.prank(eve);
        vm.expectRevert(SocialFeeVault.ClaimsPaused.selector);
        vault.claim(GH, victims[9], d2, sig2);
        // Recovery needs both: the owner rotates (48h, vetoable), the guardian resumes.
        (address fresh, uint256 freshKey) = makeAddrAndKey("fresh-attester");
        vm.prank(owner);
        vault.proposeAttester(fresh);
        _warp(48 hours);
        vm.prank(owner);
        vault.acceptAttester();
        vm.prank(guardian);
        vault.resumeClaims();
        // The stolen key is now worthless; honest owners claim with the new key (within the budget).
        (uint64 d3, bytes memory sig3) = _sig(attesterKey, victims[9], eve);
        vm.prank(eve);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        vault.claim(GH, victims[9], d3, sig3);
        assertEq(_claim(freshKey, victims[9], address(0xCAFE)), 100 ether);
        assertEq(vault.totalOwed(), 700 ether, "every untouched account is still owed in full");
    }

    // ───────────────────────── malicious owner ─────────────────────────

    function test_maliciousOwner_rotationIsDelayedAndVetoed() public {
        uint64 dev = _account(500 ether);
        (address evil, uint256 evilKey) = makeAddrAndKey("owner-key");
        vm.prank(owner);
        vault.proposeAttester(evil);
        // Not before the delay.
        _warp(48 hours - 1);
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.AttesterDelay.selector);
        vault.acceptAttester();
        // The guardian vetoes; there is nothing left to accept.
        vm.prank(guardian);
        vault.cancelAttester();
        _warp(1);
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.NoPendingAttester.selector);
        vault.acceptAttester();
        // A fresh proposal restarts the full delay; the guardian can veto every time.
        vm.prank(owner);
        vault.proposeAttester(evil);
        vm.prank(guardian);
        vault.cancelAttester();
        // The owner's key never verifies, and the vault keeps the original attester.
        (uint64 d, bytes memory sig) = _sig(evilKey, dev, owner);
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        vault.claim(GH, dev, d, sig);
        assertEq(vault.attester(), attester);
        assertEq(vault.claimable(GH, dev), 500 ether);
    }

    function test_maliciousOwner_cannotRemoveOrBecomeTheGuardian() public {
        vm.startPrank(owner);
        vm.expectRevert(SocialFeeVault.OnlyGuardian.selector);
        vault.setGuardian(owner);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.transferOwnership(guardian);
        vm.expectRevert(SocialFeeVault.RenounceDisabled.selector);
        vault.renounceOwnership();
        vm.stopPrank();
        // Nor can anyone else act as the guardian or the owner.
        vm.startPrank(eve);
        vm.expectRevert(SocialFeeVault.OnlyGuardian.selector);
        vault.resumeClaims();
        vm.expectRevert(SocialFeeVault.OnlyOwnerOrGuardian.selector);
        vault.pauseClaims();
        vm.expectRevert(SocialFeeVault.OnlyOwnerOrGuardian.selector);
        vault.cancelAttester();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        vault.proposeAttester(eve);
        vm.stopPrank();
        // The guardian can hand on its role, but never to the owner.
        vm.prank(guardian);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.setGuardian(owner);
    }

    /// S2-03: no path through a pending ownership transfer makes the owner and the guardian one address.
    function test_ownerAndGuardianNeverMerge_viaPendingOwner() public {
        address x = makeAddr("x");
        // The owner can't propose the guardian.
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.transferOwnership(guardian);
        // While x is the pending owner, the guardian can't hand its role to x (the reviewer's path).
        vm.prank(owner);
        vault.transferOwnership(x);
        vm.prank(guardian);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.setGuardian(x);
        // A normal hand-over still works and keeps two parties.
        vm.prank(x);
        vault.acceptOwnership();
        assertEq(vault.owner(), x);
        assertEq(vault.guardian(), guardian);
        vm.prank(guardian);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.setGuardian(x); // nor to the new owner
    }

    /// Defence in depth: even if the guardian were somehow the pending owner, acceptOwnership refuses it.
    function test_guardianCannotAcceptOwnership() public {
        address x = makeAddr("x");
        vm.prank(owner);
        vault.transferOwnership(x);
        vm.prank(guardian);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.setGuardian(x);
        // Force the forbidden state the checks guard against, then prove acceptOwnership still refuses it.
        vm.store(address(vault), _guardianSlot(), bytes32(uint256(uint160(x))));
        assertEq(vault.guardian(), x);
        vm.prank(x);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        vault.acceptOwnership();
    }

    function _guardianSlot() internal view returns (bytes32 slot) {
        for (uint256 i; i < 20; ++i) {
            if (address(uint160(uint256(vm.load(address(vault), bytes32(i))))) == guardian) return bytes32(i);
        }
        revert("guardian slot not found");
    }

    function test_guardian_cannotRotateOrMoveFunds() public {
        uint64 dev = _account(50 ether);
        vm.startPrank(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        vault.proposeAttester(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        vault.acceptAttester();
        vm.stopPrank();
        assertEq(vault.claimable(GH, dev), 50 ether);
    }

    function test_constructor_guardianIsASecondParty() public {
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        new SocialFeeVault(IERC20(address(whype)), address(this), address(this), owner, attester, owner);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        new SocialFeeVault(IERC20(address(whype)), address(this), address(this), owner, attester, address(0));
    }

    // ───────────────────────── fuzz: the bound holds for any sequence ─────────────────────────

    /// Random credits, claims and pauses over random times. After every step: no 24h window ever paid more than the
    /// budget at the time of its last claim, the books balance, and nothing was paid twice.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_outflowNeverExceedsTheRollingBudget(uint256 seed) public {
        uint64[4] memory uids;
        for (uint256 i; i < 4; ++i) {
            uids[i] = _account(bound(uint256(keccak256(abi.encode(seed, i))), 1 ether, 500 ether));
        }
        uint256[] memory times = new uint256[](40);
        uint256[] memory paid = new uint256[](40);
        uint256 n;
        uint256 out;
        for (uint256 step; step < 40; ++step) {
            uint256 r = uint256(keccak256(abi.encode(seed, "step", step)));
            _warp(r % 10 hours);
            uint64 uid = uids[(r >> 64) % 4];
            if ((r >> 128) % 5 == 0) {
                _credit(uid, bound(r >> 140, 1, 200 ether));
                continue;
            }
            if (vault.claimable(GH, uid) == 0) continue;
            uint256 room = vault.available();
            (uint64 d, bytes memory sig) = _sig(attesterKey, uid, eve);
            vm.prank(eve);
            try vault.claim(GH, uid, d, sig) returns (uint256 got) {
                assertLe(got, room);
                // Exact rolling sum over (now - 24h, now], recomputed from our own log.
                times[n] = vm.getBlockTimestamp();
                paid[n++] = got;
                out += got;
                uint256 inWindow;
                for (uint256 k; k < n; ++k) {
                    if (times[k] + 24 hours > vm.getBlockTimestamp()) inWindow += paid[k];
                }
                assertEq(inWindow, vault.paidInWindow(), "the vault's window sum is exact");
                uint256 base = vault.totalOwed() + inWindow;
                uint256 budget = base * 2_000 / 10_000;
                uint256 floor = base < 10 ether ? base : 10 ether;
                assertLe(inWindow, budget > floor ? budget : floor, "never more than the budget in any 24h");
            } catch (bytes memory err) {
                assertEq(bytes4(err), SocialFeeVault.ClaimLimit.selector, "only the limit may refuse");
                assertEq(room, 0);
            }
            assertEq(whype.balanceOf(address(vault)), vault.totalOwed(), "fully backed, nothing paid twice");
            assertEq(whype.balanceOf(eve), out);
        }
        uint256 owed;
        for (uint256 i; i < 4; ++i) {
            owed += vault.claimable(GH, uids[i]);
        }
        assertEq(owed, vault.totalOwed(), "per-account books add up");
    }
}
