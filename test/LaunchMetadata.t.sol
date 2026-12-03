// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "./Base.t.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// Token links (website, X, Telegram, ...) are published by appending bytes to the launch transaction's calldata
/// (web/src/lib/links.ts). No contract changes: this proves the factory ignores trailing calldata and that a launch
/// with a suffix is recorded exactly like one without.
contract LaunchMetadataForkTest is ForkBase {
    // JSON, then its byte length (uint16, big-endian), then the 6-byte marker "MOPSY" 0x01, as the app encodes it.
    function _suffix(bytes memory json) internal pure returns (bytes memory) {
        return abi.encodePacked(json, uint16(json.length), bytes5("MOPSY"), uint8(1));
    }

    function _launchWith(bytes memory suffix) internal returns (FairLaunchFactory.Launch memory l, bytes memory sent) {
        (l, sent) = _launchWith(_params(Elysium.WHYPE), suffix);
    }

    function _launchWith(FairLaunchFactory.LaunchParams memory p, bytes memory suffix)
        internal
        returns (FairLaunchFactory.Launch memory l, bytes memory sent)
    {
        sent = abi.encodePacked(abi.encodeCall(factory.launch, (p)), suffix);
        vm.prank(creator);
        (bool ok, bytes memory ret) = address(factory).call(sent);
        assertTrue(ok, "launch with trailing calldata succeeds");
        (uint256 id,) = abi.decode(ret, (uint256, address));
        l = factory.getLaunch(id);
    }

    function test_trailingCalldataIsIgnoredByTheFactory() public {
        bytes memory json = bytes(
            '{"v":1,"website":"https://mopsy.example","x":"https://x.com/mopsy","links":[{"label":"Docs","url":"https://docs.example"}]}'
        );
        uint256 snap = vm.snapshotState();
        (FairLaunchFactory.Launch memory plain,) = _launchWith("");
        vm.revertToState(snap);
        (FairLaunchFactory.Launch memory withLinks, bytes memory sent) = _launchWith(_suffix(json));

        // Same deterministic launch either way: same token, pool, position and terms.
        assertEq(withLinks.token, plain.token);
        assertEq(PoolId.unwrap(withLinks.poolId), PoolId.unwrap(plain.poolId));
        assertEq(withLinks.positionId, plain.positionId);
        assertEq(withLinks.liquidity, plain.liquidity);
        assertEq(withLinks.creator, creator);
        assertEq(LaunchToken(withLinks.token).totalSupply(), LaunchToken(plain.token).totalSupply());
        // And the links are recoverable from the calldata the creator signed.
        assertEq(bytes6(_tail(sent, 6)), bytes6(abi.encodePacked(bytes5("MOPSY"), uint8(1))));
    }

    /// A launch with the creator's initial buy and lock: same pool, buy and lock with or without links.
    function test_initialBuyLaunchWithLinks() public {
        FairLaunchFactory.LaunchParams memory p = _params(Elysium.WHYPE);
        p.lockBps = 2_500;
        p.lockDuration = 90 days;
        bytes memory json = bytes('{"v":1,"t":"https://t.me/flex","l":[["GitHub","https://github.com/flex"]]}');
        uint256 snap = vm.snapshotState();
        (FairLaunchFactory.Launch memory plain,) = _launchWithValue(p, "", 1 ether);
        vm.revertToState(snap);
        (FairLaunchFactory.Launch memory withLinks,) = _launchWithValue(p, _suffix(json), 1 ether);
        assertEq(withLinks.token, plain.token);
        assertEq(withLinks.liquidity, plain.liquidity);
        assertEq(withLinks.initialBuyTokens, plain.initialBuyTokens);
        assertEq(withLinks.lockedTokens, plain.lockedTokens);
        assertGt(withLinks.lockedTokens, 0);
    }

    function _launchWithValue(FairLaunchFactory.LaunchParams memory p, bytes memory suffix, uint256 value)
        internal
        returns (FairLaunchFactory.Launch memory l, bytes memory sent)
    {
        sent = abi.encodePacked(abi.encodeCall(factory.launch, (p)), suffix);
        vm.deal(creator, value);
        vm.prank(creator);
        (bool ok, bytes memory ret) = address(factory).call{value: value}(sent);
        assertTrue(ok, "launch with trailing calldata succeeds");
        (uint256 id,) = abi.decode(ret, (uint256, address));
        l = factory.getLaunch(id);
    }

    /// The largest suffix the app allows (2,048 bytes of JSON) still launches normally.
    function test_maximumSuffixLaunches() public {
        bytes memory json = new bytes(2048);
        for (uint256 i; i < json.length; ++i) json[i] = "a";
        (FairLaunchFactory.Launch memory l,) = _launchWith(_suffix(json));
        assertEq(l.creator, creator);
    }

    function _tail(bytes memory b, uint256 n) internal pure returns (bytes memory out) {
        out = new bytes(n);
        for (uint256 i; i < n; ++i) out[i] = b[b.length - n + i];
    }
}
