// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "./Base.t.sol";
import {TokenLock, TokenLocker} from "../src/TokenLocker.sol";

/// What an EIP-7702 smart account does for a wallet batch: run each call from the account itself, all or nothing.
contract BatchExecutor {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    function execute(Call[] calldata calls) external payable {
        require(msg.sender == address(this), "only the account itself");
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

/// Locks made after a launch, through the real factory, hook and PoolManager on an Elysium fork.
contract TokenLockerForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    TokenLocker tl;

    function setUp() public override {
        super.setUp();
        tl = new TokenLocker();
    }

    /// A launch with holder rewards in WHYPE and a creator buy, nothing locked at launch.
    function _launched() internal returns (uint256 id, LaunchToken t, uint256 bought) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        (id, t, bought) = _launchBuy(p, 1 ether);
        assertGt(bought, 0);
    }

    function _lock(LaunchToken t, uint256 amount, uint256 duration) internal returns (TokenLock l) {
        vm.startPrank(creator);
        t.approve(address(tl), amount);
        (, address a) = tl.lockTokens(t, creator, amount, uint40(vm.getBlockTimestamp() + duration));
        vm.stopPrank();
        l = TokenLock(a);
        assertEq(l.total(), amount);
    }

    function test_lockAfterLaunch_thenClaimAtUnlock() public {
        (, LaunchToken t, uint256 bought) = _launched();
        uint256 t0 = vm.getBlockTimestamp();
        TokenLock l = _lock(t, bought, 30 days);
        assertEq(t.balanceOf(creator), 0);
        vm.warp(t0 + 30 days - 1);
        vm.prank(creator);
        vm.expectRevert(TokenLock.NothingToClaim.selector);
        l.claim();
        vm.warp(t0 + 30 days);
        vm.prank(creator);
        assertEq(l.claim(), bought);
        assertEq(t.balanceOf(creator), bought);
    }

    function test_lockedTokensKeepEarningRewards_forBeneficiary() public {
        (uint256 id, LaunchToken t, uint256 bought) = _launched();
        TokenLock l = _lock(t, bought, 90 days);
        _fundWhype(bob, 20 ether);
        _swap(bob, id, true, -5 ether);
        _swap(bob, id, false, -int256(t.balanceOf(bob) / 2));
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());

        uint256 earned = t.claimable(address(l));
        assertGt(earned, 0, "the lock is a holder like any other");
        uint256 w0 = IERC20(WHYPE).balanceOf(creator);
        vm.prank(eve); // anyone may trigger it; only the beneficiary receives
        assertEq(l.claimRewards(), earned);
        assertEq(IERC20(WHYPE).balanceOf(creator) - w0, earned);
        assertEq(t.balanceOf(address(l)), bought, "the locked tokens stay locked");

        // Rewards the keeper pushes to the lock (payout) are forwarded the same way.
        _swap(bob, id, false, -int256(t.balanceOf(bob) / 2));
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        address[] memory holders = new address[](1);
        holders[0] = address(l);
        uint256 pushed = t.payout(holders, 0);
        assertGt(pushed, 0);
        uint256 w1 = IERC20(WHYPE).balanceOf(creator);
        assertEq(l.sweep(IERC20(WHYPE)), pushed);
        assertEq(IERC20(WHYPE).balanceOf(creator) - w1, pushed);
    }

    /// Launch and lock in one transaction with the deployed contracts as they are: the creator's wallet batches
    /// launch -> approve -> lockTokens (EIP-5792 / EIP-7702). The token address is the factory's next CREATE address,
    /// and minTokensOut is a floor the launch guarantees, so the batch can lock it. The launch's creator stays the
    /// wallet, not a helper contract. If another launch lands first, the predicted token is someone else's and the
    /// whole batch reverts: nothing is launched half-locked.
    function test_atomicLaunchAndLock_viaWalletBatch() public {
        vm.setEvmVersion("prague");
        (address wallet, uint256 key) = makeAddrAndKey("batchCreator");
        BatchExecutor impl = new BatchExecutor();
        vm.signAndAttachDelegation(address(impl), key);
        vm.deal(wallet, 10 ether);

        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.minTokensOut = 1_000_000 ether;
        address predicted = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        uint40 unlock = uint40(vm.getBlockTimestamp() + 180 days);
        BatchExecutor.Call[] memory calls = new BatchExecutor.Call[](3);
        calls[0] = BatchExecutor.Call(address(factory), 1 ether, abi.encodeCall(FairLaunchFactory.launch, (p)));
        calls[1] = BatchExecutor.Call(predicted, 0, abi.encodeCall(IERC20.approve, (address(tl), p.minTokensOut)));
        calls[2] = BatchExecutor.Call(
            address(tl), 0, abi.encodeCall(TokenLocker.lockTokens, (IERC20(predicted), wallet, p.minTokensOut, unlock))
        );
        vm.prank(wallet, wallet);
        BatchExecutor(wallet).execute(calls);

        uint256 id = factory.launchCount() - 1;
        assertEq(factory.getLaunch(id).token, predicted);
        assertEq(factory.getLaunch(id).creator, wallet, "the wallet is the creator");
        TokenLock l = TokenLock(tl.lockAddress(tl.lockCount() - 1));
        assertEq(address(l.token()), predicted);
        assertEq(l.beneficiary(), wallet);
        assertEq(l.total(), p.minTokensOut);
        assertGt(IERC20(predicted).balanceOf(wallet), 0, "the rest of the buy is free");

        // Someone else's launch lands first: the next prediction is stale and the batch reverts as a whole.
        address stale = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        _launch(_params(WHYPE));
        calls[1] = BatchExecutor.Call(stale, 0, abi.encodeCall(IERC20.approve, (address(tl), p.minTokensOut)));
        calls[2] = BatchExecutor.Call(
            address(tl), 0, abi.encodeCall(TokenLocker.lockTokens, (IERC20(stale), wallet, p.minTokensOut, unlock))
        );
        uint256 launches = factory.launchCount();
        vm.prank(wallet, wallet);
        vm.expectRevert();
        BatchExecutor(wallet).execute(calls);
        assertEq(factory.launchCount(), launches, "no launch without its lock");
    }

    /// Vesting a launch token after the launch, with part of the creator buy left free.
    function test_vestPartOfCreatorBuy() public {
        (, LaunchToken t, uint256 bought) = _launched();
        uint40 s = uint40(vm.getBlockTimestamp());
        uint256 amount = bought / 2;
        vm.startPrank(creator);
        t.approve(address(tl), amount);
        (, address a) = tl.createVesting(t, alice, amount, s, s + 30 days, s + 120 days);
        vm.stopPrank();
        TokenLock l = TokenLock(a);
        assertEq(t.balanceOf(creator), bought - amount);
        vm.warp(s + 60 days);
        vm.prank(alice);
        assertEq(l.claim(), amount / 2);
        assertEq(tl.locksOfToken(address(t)).length, 1);
    }
}
