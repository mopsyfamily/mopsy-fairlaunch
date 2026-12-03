// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "./Base.t.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PermanentLPLocker} from "../src/PermanentLPLocker.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// PR #7 + PR #8 together: launches carrying links in their calldata (PR #8) go through the whole lifecycle with
/// streamed holder rewards (PR #7): swaps, streaming, claims, vesting release, LP fee collection, permanent lock.
contract IntegrationLinksRewardsForkTest is ForkBase {
    function _suffix(bytes memory json) internal pure returns (bytes memory) {
        return abi.encodePacked(json, uint16(json.length), bytes5("MOPSY"), uint8(1));
    }

    uint256 _value; // creator's initial buy, if any

    function _launchWithLinks(FairLaunchFactory.LaunchParams memory p) internal returns (uint256 id, LaunchToken t) {
        bytes memory json = bytes('{"v":1,"w":"https://example.org/","l":[["Docs","https://docs.example.org/"]]}');
        vm.deal(creator, _value);
        vm.prank(creator);
        (bool ok, bytes memory ret) =
            address(factory).call{value: _value}(abi.encodePacked(abi.encodeCall(factory.launch, (p)), _suffix(json)));
        assertTrue(ok, "launch with links");
        address a;
        (id, a) = abi.decode(ret, (uint256, address));
        t = LaunchToken(a);
    }

    function _lifecycle(FairLaunchFactory.LaunchParams memory p) internal {
        (uint256 id, LaunchToken t) = _launchWithLinks(p);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        PoolId pid = l.poolId;
        PermanentLPLocker locker = factory.locker();

        // Swaps: alice and bob buy, bob sells part; holder shares stream, nothing is credited instantly.
        _fundWhype(alice, 10 ether);
        _fundWhype(bob, 10 ether);
        _swap(alice, id, true, -3 ether);
        _swap(bob, id, true, -2 ether);
        _swap(bob, id, false, -int256(t.balanceOf(bob) / 2));
        assertGt(hook.pendingHolderFees(pid), 0, "holder share allocated");
        assertEq(t.claimable(alice), 0, "streamed, not instant");

        // Streaming: after the hour, holders can claim; claims pull fees from the hook.
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 owedAlice = t.claimable(alice);
        assertGt(owedAlice, 0);
        uint256 w0 = IERC20(Elysium.WHYPE).balanceOf(alice);
        vm.prank(alice);
        assertEq(t.claimRewards(), owedAlice);
        assertEq(IERC20(Elysium.WHYPE).balanceOf(alice) - w0, owedAlice, "claim paid in WHYPE");
        assertLe(t.claimable(alice) + t.claimedRewards(alice) + t.claimable(bob), t.totalRewardsReceived(), "conserved");

        // LP: fees collect to the recipient, principal stays locked forever.
        uint256 r0 = IERC20(Elysium.WHYPE).balanceOf(feeRecipient);
        vm.prank(eve);
        locker.collectFees(l.positionId);
        assertGt(IERC20(Elysium.WHYPE).balanceOf(feeRecipient), r0, "LP fees collected");
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "principal untouched");
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker), "position still locked");

        // The creator's launch lock: release after expiry; released tokens then earn like any holder.
        if (l.lockedTokens != 0) {
            VestingVault vault = factory.vault();
            vm.warp(vm.getBlockTimestamp() + 400 days);
            uint256 before = t.balanceOf(creator);
            vault.release(l.lockScheduleId);
            assertEq(t.balanceOf(creator), before + l.lockedTokens, "locked tokens released");
            _swap(alice, id, true, -1 ether);
            vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
            assertGt(t.claimable(creator), 0, "released allocation earns from later streams");
        }
    }

    function test_pureFairWithLinks_fullLifecycle() public {
        _lifecycle(_params(Elysium.WHYPE));
    }

    function test_initialBuyLockWithLinks_fullLifecycle() public {
        FairLaunchFactory.LaunchParams memory p = _params(Elysium.WHYPE);
        p.lockBps = 6_000;
        p.lockDuration = 180 days;
        _value = 1 ether;
        _lifecycle(p);
    }
}
