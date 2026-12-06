// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {DeployChecks} from "./DeployChecks.sol";

/// Read-only verification of a MOPSY deployment on Elysium mainnet (or a fork of it). Sends nothing.
///   $env:FACTORY="0x..."; $env:OWNER="0x..."; forge script script/Verify.s.sol --tc Verify --rpc-url elysium
/// Fails on any bytecode, wiring or ownership difference. A quote-asset upgrade since review is reported, not fatal:
/// launches keep working, but the change must be reviewed (docs/DEPLOYMENT.md, "Quote assets").
/// With WRITE_RECORD=1 it writes the verified deployment record (RECORD, default deployments/99901.json).
contract Verify is Script {
    function run() external {
        FairLaunchFactory factory = FairLaunchFactory(vm.envAddress("FACTORY"));
        FairLaunchHook hook = factory.hook();
        DeployChecks.Roles memory none; // an existing deployment may have rotated its roles: checked for presence only
        DeployChecks.postDeploy(hook, factory, vm.envAddress("OWNER"), vm.envAddress("TREASURY"), none, false);
        console.log("factory ", address(factory));
        console.log("hook    ", address(hook));
        console.log("locker  ", address(factory.locker()));
        console.log("vault   ", address(factory.vault()));
        console.log("social  ", address(factory.socialVault()));
        console.log("feeVault", hook.protocolVault());
        console.log("LP collector", factory.locker().collector());
        console.log("LP recipient", factory.locker().feeRecipient());
        console.log("attester    ", factory.socialVault().attester());
        console.log("guardian    ", factory.socialVault().guardian());
        console.log("launches", factory.launchCount());
        console.log("bytecode, wiring and ownership: OK");
        bool reviewed = true;
        try new QuoteProbe().check() {
            console.log("quote assets: as reviewed");
        } catch Error(string memory why) {
            reviewed = false;
            console.log("WARNING quote assets:", why);
        }
        if (vm.envOr("WRITE_RECORD", false)) _record(factory, hook, reviewed);
    }

    function _record(FairLaunchFactory factory, FairLaunchHook hook, bool reviewed) internal {
        string memory k = "verified";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "verifiedAtBlock", block.number);
        vm.serializeAddress(k, "owner", factory.owner());
        vm.serializeAddress(k, "factory", address(factory));
        vm.serializeAddress(k, "hook", address(hook));
        vm.serializeAddress(k, "locker", address(factory.locker()));
        vm.serializeAddress(k, "vault", address(factory.vault()));
        vm.serializeAddress(k, "socialVault", address(factory.socialVault()));
        vm.serializeAddress(k, "protocolFeeVault", hook.protocolVault());
        vm.serializeAddress(k, "lpCollector", factory.locker().collector());
        vm.serializeAddress(k, "lpRecipient", factory.locker().feeRecipient());
        vm.serializeAddress(k, "attester", factory.socialVault().attester());
        vm.serializeAddress(k, "guardian", factory.socialVault().guardian());
        vm.serializeBytes32(k, "factoryCodehash", address(factory).codehash);
        vm.serializeBytes32(k, "hookCodehash", address(hook).codehash);
        vm.serializeAddress(k, "quoteUpgradeAuthority", DeployChecks.QUOTE_UPGRADE_AUTHORITY);
        vm.serializeBool(k, "quoteAssetsAsReviewed", reviewed);
        string memory out = vm.serializeUint(k, "launches", factory.launchCount());
        string memory path = vm.envOr("RECORD", string("deployments/99901.json"));
        vm.writeJson(out, path);
        console.log("wrote", path);
    }
}

/// Lets the script try/catch the quote-asset check (scripts may not call themselves). Local only, never broadcast.
contract QuoteProbe {
    function check() external view {
        DeployChecks.checkQuoteAssets();
    }
}
