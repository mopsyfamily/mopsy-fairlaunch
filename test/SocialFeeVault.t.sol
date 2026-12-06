// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// v2 Phase 2: a creator's fee share to a GitHub or X account, held by the SocialFeeVault until the account's owner
/// claims it with a short-lived attester authorization bound to chain, contract, account, wallet and nonce.
/// A smart-contract wallet (a Safe, say) claiming for itself.
contract ClaimerWallet {
    function claim(SocialFeeVault v, uint8 provider, uint64 uid, uint64 deadline, bytes calldata sig)
        external
        returns (uint256)
    {
        return v.claim(provider, uid, deadline, sig);
    }
}

contract SocialFeeVaultTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    uint8 constant GH = 1;
    uint8 constant X = 2;
    uint64 constant DEV = 583231; // a GitHub numeric user id (synthetic)
    uint64 constant XID = 44196397; // an X numeric user id (synthetic)

    function _socialParams(uint8 kind, uint64 uid, uint16 shareBps, uint16 rewardBps)
        internal
        view
        returns (FairLaunchFactory.LaunchParams memory p)
    {
        p = _params(WHYPE);
        (p.shareKind, p.shareSocialId, p.shareBps, p.rewardBps, p.shareRecipient) =
        (kind, uid, shareBps, rewardBps, address(0));
    }

    /// Launch a social pool, trade it and distribute. Returns what the vault was credited.
    function _socialLaunchTraded(uint8 kind, uint64 uid) internal returns (uint256 id, PoolId pid, uint256 toShare) {
        (id,) = _launch(_socialParams(kind, uid, 3_000, 0));
        pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 10 ether);
        _swap(alice, id, true, -10 ether);
        (,, toShare) = hook.distribute(pid);
    }

    function _sig(uint256 key, uint8 provider, uint64 uid, address to, uint64 nonce, uint64 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, social.claimDigest(provider, uid, to, nonce, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _auth(uint8 provider, uint64 uid, address to) internal view returns (uint64 deadline, bytes memory sig) {
        (,, uint64 nonce) = social.account(provider, uid);
        deadline = uint64(block.timestamp + 10 minutes);
        sig = _sig(attesterKey, provider, uid, to, nonce, deadline);
    }

    // ───────────────────────── launch and accrual ─────────────────────────

    function test_socialLaunch_bindsAndAccrues() public {
        (uint256 id, PoolId pid, uint256 toShare) = _socialLaunchTraded(GH, DEV);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(l.shareRecipient, address(social), "share goes to the vault");
        assertEq(l.shareKind, GH);
        assertEq(l.shareSocialId, DEV);
        assertEq(social.accountOf(pid), social.accountKey(GH, DEV));
        assertTrue(hook.getConfig(pid).shareSocial);
        assertGt(toShare, 0);
        assertEq(social.claimable(GH, DEV), toShare);
        assertEq(IERC20(WHYPE).balanceOf(address(social)), toShare, "fully backed");
        // The same numeric id on the other provider is another account.
        assertEq(social.claimable(X, DEV), 0);
    }

    function test_creatorAndHolderPayoutsUnaffected() public {
        (uint256 id,) = _launch(_socialParams(X, XID, 4_000, 6_000));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        _fundWhype(alice, 10 ether);
        _swap(alice, id, true, -10 ether);
        uint256 tokenW = IERC20(WHYPE).balanceOf(l.token);
        uint256 creatorW = IERC20(WHYPE).balanceOf(feeRecipient);
        (uint256 toR, uint256 toH, uint256 toS) = hook.distribute(l.poolId);
        assertEq(IERC20(WHYPE).balanceOf(l.token) - tokenW, toH, "holders paid exactly their part");
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient) - creatorW, toR, "creator wallet paid exactly its part");
        assertEq(social.claimable(X, XID), toS, "social share credited exactly");
        assertEq(IERC20(WHYPE).balanceOf(address(social)), toS, "and backed");
        // 40% of the creator side (all of it, but the 1 wei the hook keeps warm).
        assertApproxEqAbs(toS, (toR + toH + toS + 2) * 4_000 / 10_000, 2);
    }

    function test_oneAccountAcrossPoolsAggregates() public {
        (,, uint256 a) = _socialLaunchTraded(GH, DEV);
        (,, uint256 b) = _socialLaunchTraded(GH, DEV);
        assertEq(social.claimable(GH, DEV), a + b);
        assertEq(IERC20(WHYPE).balanceOf(address(social)), a + b);
    }

    function test_factoryValidatesSocialParams() public {
        FairLaunchFactory.LaunchParams memory p = _socialParams(3, DEV, 3_000, 0);
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector); // unknown provider
        p = _socialParams(GH, 0, 3_000, 0);
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector); // no user id
        p = _socialParams(GH, DEV, 0, 0);
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector); // no share
        p = _socialParams(GH, DEV, 3_000, 0);
        p.shareRecipient = eve;
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector); // a wallet AND an account
        p = _params(WHYPE);
        (p.shareRecipient, p.shareBps, p.shareSocialId) = (eve, 3_000, DEV);
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector); // wallet share with a stray user id
        p = _socialParams(GH, DEV, 3_000, 0);
        p.quote = Elysium.KHYPE; // the vault pays WHYPE only
        _expectLaunchRevert(p, FairLaunchFactory.BadShares.selector);
        p = _params(WHYPE);
        p.feeRecipient = address(social);
        _expectLaunchRevert(p, FairLaunchFactory.BadRecipient.selector);
        p = _params(WHYPE);
        (p.shareRecipient, p.shareBps) = (address(social), 3_000);
        _expectLaunchRevert(p, FairLaunchFactory.BadRecipient.selector); // no wallet share straight into the vault
    }

    function _expectLaunchRevert(FairLaunchFactory.LaunchParams memory p, bytes4 sel) internal {
        vm.prank(creator);
        vm.expectRevert(sel);
        factory.launch(p);
    }

    function test_onlyFactoryBinds_onlyHookCredits() public {
        (, PoolId pid,) = _socialLaunchTraded(GH, DEV);
        vm.prank(eve);
        vm.expectRevert(SocialFeeVault.OnlyFactory.selector);
        social.bind(PoolId.wrap(bytes32(uint256(1))), GH, 7);
        vm.prank(address(factory));
        vm.expectRevert(SocialFeeVault.AlreadyBound.selector);
        social.bind(pid, X, 7); // a pool's account is fixed forever
        vm.startPrank(address(factory));
        vm.expectRevert(SocialFeeVault.BadProvider.selector);
        social.bind(PoolId.wrap(bytes32(uint256(1))), 0, 7);
        vm.expectRevert(SocialFeeVault.BadUserId.selector);
        social.bind(PoolId.wrap(bytes32(uint256(1))), X, 0);
        vm.stopPrank();
        vm.prank(eve);
        vm.expectRevert(SocialFeeVault.OnlyHook.selector);
        social.credit(pid, 1 ether);
        vm.prank(address(hook));
        vm.expectRevert(SocialFeeVault.NotBound.selector);
        social.credit(PoolId.wrap(bytes32(uint256(1))), 1);
    }

    // ───────────────────────── claims ─────────────────────────

    function test_claim_paysTheCallerOnce() public {
        (,, uint256 owed) = _socialLaunchTraded(GH, DEV);
        (uint64 deadline, bytes memory sig) = _auth(GH, DEV, bob);
        vm.expectEmit(address(social));
        emit SocialFeeVault.Claimed(social.accountKey(GH, DEV), bob, owed, 0);
        vm.prank(bob);
        assertEq(social.claim(GH, DEV, deadline, sig), owed);
        assertEq(IERC20(WHYPE).balanceOf(bob), owed);
        assertEq(social.claimable(GH, DEV), 0);
        (uint256 accrued, uint256 claimed, uint64 nonce) = social.account(GH, DEV);
        assertEq(accrued, owed);
        assertEq(claimed, owed);
        assertEq(nonce, 1);
        // Replay of the same authorization: the nonce moved on.
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, deadline, sig);
    }

    function test_claim_laterAccrualNeedsAFreshAuthorization() public {
        (uint256 id, PoolId pid, uint256 first) = _socialLaunchTraded(GH, DEV);
        (uint64 d, bytes memory sig) = _auth(GH, DEV, bob);
        vm.prank(bob);
        social.claim(GH, DEV, d, sig);
        _swap(alice, id, false, -int256(LaunchToken(factory.getLaunch(id).token).balanceOf(alice) / 2));
        (,, uint256 second) = hook.distribute(pid);
        assertEq(social.claimable(GH, DEV), second);
        (d, sig) = _auth(GH, DEV, bob);
        vm.prank(bob);
        assertEq(social.claim(GH, DEV, d, sig), second);
        assertEq(IERC20(WHYPE).balanceOf(bob), first + second);
    }

    /// Two authorizations issued at once (two tabs, or a switched wallet) share the account's nonce: the first claim
    /// pays everything, the second can't pay again.
    function test_claim_concurrentAuthorizationsPayOnce() public {
        (,, uint256 owed) = _socialLaunchTraded(GH, DEV);
        (uint64 d1, bytes memory toBob) = _auth(GH, DEV, bob);
        (uint64 d2, bytes memory toEve) = _auth(GH, DEV, eve); // the user switched wallets and asked again
        vm.warp(block.timestamp + 1);
        (uint64 d3, bytes memory toBobAgain) = _auth(GH, DEV, bob);
        vm.prank(eve);
        assertEq(social.claim(GH, DEV, d2, toEve), owed);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d1, toBob);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d3, toBobAgain);
        assertEq(IERC20(WHYPE).balanceOf(bob), 0);
        assertEq(IERC20(WHYPE).balanceOf(eve), owed);
        (, uint256 claimed, uint64 nonce) = social.account(GH, DEV);
        assertEq(claimed, owed);
        assertEq(nonce, 1);
    }

    /// A failed payout reverts the whole claim: nothing is marked claimed, the nonce doesn't move, and the same
    /// authorization works once the transfer can go through.
    function test_claim_failedTransferChangesNothing() public {
        (,, uint256 owed) = _socialLaunchTraded(GH, DEV);
        (uint64 d, bytes memory sig) = _auth(GH, DEV, bob);
        vm.mockCallRevert(WHYPE, abi.encodeWithSelector(IERC20.transfer.selector), "paused token");
        vm.prank(bob);
        vm.expectRevert();
        social.claim(GH, DEV, d, sig);
        (, uint256 claimed, uint64 nonce) = social.account(GH, DEV);
        assertEq(claimed, 0);
        assertEq(nonce, 0);
        assertEq(social.claimable(GH, DEV), owed);
        vm.clearMockedCalls();
        vm.prank(bob);
        assertEq(social.claim(GH, DEV, d, sig), owed);
    }

    /// A contract wallet claims like any other: the authorization names it and it sends the claim itself.
    function test_claim_contractWallet() public {
        (,, uint256 owed) = _socialLaunchTraded(GH, DEV);
        ClaimerWallet w = new ClaimerWallet();
        (uint64 d, bytes memory sig) = _auth(GH, DEV, address(w));
        assertEq(w.claim(social, GH, DEV, d, sig), owed);
        assertEq(IERC20(WHYPE).balanceOf(address(w)), owed);
    }

    /// Unknown provider numbers hold nothing (only bind writes accounts, and it refuses them), and only 65-byte
    /// signatures are accepted (no compact EIP-2098 second encoding of the same authorization).
    function test_claim_unknownProviderAndCompactSignature() public {
        _socialLaunchTraded(GH, DEV);
        uint64 deadline = uint64(block.timestamp + 10 minutes);
        for (uint8 p = 0; p < 5; p += 3) {
            bytes memory sig = _sig(attesterKey, p, DEV, bob, 0, deadline);
            vm.prank(bob);
            vm.expectRevert(SocialFeeVault.NothingToClaim.selector);
            social.claim(p, DEV, deadline, sig);
        }
        (uint8 v, bytes32 r, bytes32 s_) = vm.sign(attesterKey, social.claimDigest(GH, DEV, bob, 0, deadline));
        bytes32 vs = bytes32(uint256(v - 27) << 255 | uint256(s_));
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, deadline, abi.encodePacked(r, vs));
    }

    /// The authorization names the wallet: anyone else submitting it (a front-runner, say) is rejected.
    function test_claim_wrongCallerRejected() public {
        _socialLaunchTraded(GH, DEV);
        (uint64 d, bytes memory sig) = _auth(GH, DEV, bob);
        vm.prank(eve);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, sig);
    }

    /// An authorization for one account cannot claim another's balance (account substitution), nor the same id on
    /// the other provider.
    function test_claim_accountSubstitutionRejected() public {
        _socialLaunchTraded(GH, DEV);
        _socialLaunchTraded(X, DEV);
        (uint64 d, bytes memory sig) = _auth(GH, 999, eve); // eve's own (empty) GitHub account
        vm.startPrank(eve);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, sig);
        (d, sig) = _auth(X, DEV, eve);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, sig);
        vm.stopPrank();
    }

    function test_claim_deadlines() public {
        _socialLaunchTraded(GH, DEV);
        uint64 d = uint64(block.timestamp + 5 minutes);
        bytes memory sig = _sig(attesterKey, GH, DEV, bob, 0, d);
        vm.warp(d + 1);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.Expired.selector);
        social.claim(GH, DEV, d, sig);
        d = uint64(block.timestamp + 15 minutes + 1);
        sig = _sig(attesterKey, GH, DEV, bob, 0, d);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.DeadlineTooFar.selector);
        social.claim(GH, DEV, d, sig);
        d = uint64(block.timestamp + 15 minutes); // the limit itself is fine
        sig = _sig(attesterKey, GH, DEV, bob, 0, d);
        vm.prank(bob);
        social.claim(GH, DEV, d, sig);
    }

    function test_claim_wrongSignerOrMalformedRejected() public {
        _socialLaunchTraded(GH, DEV);
        uint64 d = uint64(block.timestamp + 5 minutes);
        (, uint256 eveKey) = makeAddrAndKey("eve-signer");
        bytes memory forged = _sig(eveKey, GH, DEV, bob, 0, d);
        bytes memory wrongNonce = _sig(attesterKey, GH, DEV, bob, 1, d);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attesterKey, social.claimDigest(GH, DEV, bob, 0, d));
        vm.startPrank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, forged);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, hex"1234");
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, new bytes(65));
        // The high-s twin of a valid signature (malleability) is refused.
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory twin = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, twin);
        // Wrong nonce.
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, wrongNonce);
        social.claim(GH, DEV, d, abi.encodePacked(r, s, v)); // the genuine one still works
        vm.stopPrank();
    }

    /// Signatures are bound to this chain and this vault (EIP-712 domain).
    function test_claim_domainBound() public {
        _socialLaunchTraded(GH, DEV);
        uint64 d = uint64(block.timestamp + 5 minutes);
        // Same parameters, another vault address: its digest differs, so its signature fails here.
        SocialFeeVault other =
            new SocialFeeVault(IERC20(WHYPE), address(factory), address(hook), owner, attester, guardian);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attesterKey, other.claimDigest(GH, DEV, bob, 0, d));
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, abi.encodePacked(r, s, v));
        // A signature made for this vault on another chain id fails too.
        bytes memory sig = _sig(attesterKey, GH, DEV, bob, 0, d);
        vm.chainId(1);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, sig);
        vm.chainId(Elysium.CHAIN_ID);
        vm.prank(bob);
        social.claim(GH, DEV, d, sig);
    }

    function test_claim_nothingToClaim() public {
        (uint64 d, bytes memory sig) = _auth(GH, 4242, bob);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.NothingToClaim.selector);
        social.claim(GH, 4242, d, sig);
    }

    // ───────────────────────── owner: attester rotation, pause ─────────────────────────

    function test_pause_stopsClaimsNeverCredits() public {
        (uint256 id, PoolId pid, uint256 a) = _socialLaunchTraded(GH, DEV);
        vm.prank(owner);
        social.pauseClaims();
        (uint64 d, bytes memory sig) = _auth(GH, DEV, bob);
        vm.prank(bob);
        vm.expectRevert(SocialFeeVault.ClaimsPaused.selector);
        social.claim(GH, DEV, d, sig);
        // Trading and distribution go on: the vault still accrues.
        _swap(alice, id, false, -int256(LaunchToken(factory.getLaunch(id).token).balanceOf(alice) / 2));
        (,, uint256 b) = hook.distribute(pid);
        assertGt(b, 0);
        assertEq(social.claimable(GH, DEV), a + b);
        vm.prank(owner);
        vm.expectRevert(SocialFeeVault.OnlyGuardian.selector); // the owner alone cannot undo a pause
        social.resumeClaims();
        vm.prank(guardian);
        social.resumeClaims();
        vm.prank(bob);
        assertEq(social.claim(GH, DEV, d, sig), a + b);
    }

    function test_attesterRotation() public {
        _socialLaunchTraded(GH, DEV);
        (uint64 d, bytes memory oldSig) = _auth(GH, DEV, bob);
        (address next, uint256 nextKey) = makeAddrAndKey("next-attester");
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        social.proposeAttester(next);
        vm.startPrank(owner);
        vm.expectRevert(SocialFeeVault.BadAddress.selector);
        social.proposeAttester(address(0));
        social.proposeAttester(next);
        vm.expectRevert(SocialFeeVault.AttesterDelay.selector);
        social.acceptAttester();
        vm.warp(vm.getBlockTimestamp() + 48 hours);
        social.acceptAttester();
        vm.expectRevert(SocialFeeVault.RenounceDisabled.selector);
        social.renounceOwnership();
        vm.stopPrank();
        assertEq(social.attester(), next);
        assertEq(social.pendingAttester(), address(0));
        // The retired key's authorizations die with it, even fresh ones it signs after the rotation.
        oldSig;
        d = uint64(vm.getBlockTimestamp() + 5 minutes);
        bytes memory retired = _sig(attesterKey, GH, DEV, bob, 0, d);
        bytes memory current = _sig(nextKey, GH, DEV, bob, 0, d);
        vm.startPrank(bob);
        vm.expectRevert(SocialFeeVault.BadSignature.selector);
        social.claim(GH, DEV, d, retired);
        social.claim(GH, DEV, d, current);
        vm.stopPrank();
    }

    /// No sweep or admin withdrawal exists. This does NOT mean the owner has no path to balances: the attester is
    /// trusted, and rotating it is delayed and vetoable (see SocialFeeVaultLimits.t.sol), not impossible.
    function test_noSweepFunctions() public {
        _socialLaunchTraded(GH, DEV);
        string[4] memory sigs =
            ["withdraw(uint256)", "sweep(address)", "rescue(address,uint256)", "transfer(address,uint256)"];
        vm.startPrank(owner);
        for (uint256 i; i < sigs.length; ++i) {
            (bool ok,) = address(social).call(abi.encodeWithSignature(sigs[i], owner, 1 ether));
            assertFalse(ok, sigs[i]);
        }
        vm.stopPrank();
    }

    /// Dual launch, GitHub side: any creator-wallet / GitHub split (1–100% to GitHub) and any holders / GitHub split.
    /// Every part is paid exactly, the vault is credited exactly the GitHub part and holds it, and the account's owner
    /// claims exactly that, once, to a wallet of their choice.
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_githubSplit_exactPayoutAndClaim(uint16 shareBps, bool withHolders, uint96 buy, uint256 seed)
        public
    {
        shareBps = uint16(bound(shareBps, 1, 10_000));
        uint16 rewardBps = withHolders && shareBps < 10_000 ? uint16(10_000 - shareBps) : 0;
        buy = uint96(bound(buy, 0.01 ether, 20 ether));
        address to = makeAddr(vm.toString(seed)); // the owner's chosen wallet
        (uint256 id,) = _launch(_socialParams(GH, DEV, shareBps, rewardBps));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(l.shareKind, GH);
        assertEq(l.shareSocialId, DEV, "bound to the numeric id");
        assertEq(l.shareRecipient, address(social));
        assertEq(l.shareBps, shareBps);
        assertEq(l.rewardBps, rewardBps);

        _fundWhype(alice, buy);
        _swap(alice, id, true, -int256(uint256(buy)));
        uint256 tokenW = IERC20(WHYPE).balanceOf(l.token);
        uint256 creatorW = IERC20(WHYPE).balanceOf(feeRecipient);
        (uint256 toR, uint256 toH, uint256 toS) = hook.distribute(l.poolId);
        assertEq(IERC20(WHYPE).balanceOf(l.token) - tokenW, toH, "holders: exactly their part");
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient) - creatorW, toR, "creator wallet: exactly its part");
        assertEq(social.claimable(GH, DEV), toS, "GitHub account: exactly its part");
        assertEq(IERC20(WHYPE).balanceOf(address(social)), toS, "and the vault holds it");
        uint256 side = toR + toH + toS;
        assertApproxEqAbs(toS, (side + 2) * shareBps / 10_000, 2, "the configured share of the creator side");
        if (rewardBps == 0) assertEq(toH, 0);

        (uint64 d, bytes memory sig) = _auth(GH, DEV, to);
        vm.prank(to);
        assertEq(social.claim(GH, DEV, d, sig), toS);
        assertEq(IERC20(WHYPE).balanceOf(to), toS);
        assertEq(social.claimable(GH, DEV), 0);
        vm.prank(to);
        vm.expectRevert(SocialFeeVault.BadSignature.selector); // the same authorization again
        social.claim(GH, DEV, d, sig);
    }

    /// The split's extremes, one after another on the same account: 100% GitHub (creator wallet 0%), 0.01% GitHub,
    /// and 99.99% holders with 0.01% GitHub. Each pays exactly and is claimed exactly once.
    function test_githubSplit_extremes() public {
        testFuzz_githubSplit_exactPayoutAndClaim(10_000, false, 1 ether, 1);
        testFuzz_githubSplit_exactPayoutAndClaim(1, false, 5 ether, 2);
        testFuzz_githubSplit_exactPayoutAndClaim(1, true, 5 ether, 3);
    }

    /// forge-config: default.fuzz.runs = 24
    /// Solvency over random trading, distribution and claims: the vault always holds at least what is claimable.
    function testFuzz_solvency(uint96 buyA, uint96 buyB, bool claimMid) public {
        buyA = uint96(bound(buyA, 0.01 ether, 20 ether));
        buyB = uint96(bound(buyB, 0.01 ether, 20 ether));
        (uint256 a,) = _launch(_socialParams(GH, DEV, 5_000, 5_000));
        (uint256 b,) = _launch(_socialParams(X, XID, 10_000, 0));
        _fundWhype(alice, uint256(buyA) + buyB);
        _swap(alice, a, true, -int256(uint256(buyA)));
        hook.distribute(factory.getLaunch(a).poolId);
        if (claimMid && social.claimable(GH, DEV) != 0) {
            (uint64 d, bytes memory sig) = _auth(GH, DEV, bob);
            vm.prank(bob);
            social.claim(GH, DEV, d, sig);
        }
        _swap(alice, b, true, -int256(uint256(buyB)));
        hook.distribute(factory.getLaunch(b).poolId);
        assertEq(
            IERC20(WHYPE).balanceOf(address(social)),
            social.claimable(GH, DEV) + social.claimable(X, XID),
            "vault balance equals what accounts can claim"
        );
    }
}
