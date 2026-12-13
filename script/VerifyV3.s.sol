// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {Elysium} from "../src/Elysium.sol";
import {FairLaunchFactoryV3} from "../src/FairLaunchFactoryV3.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {DeployV3} from "./DeployV3.s.sol";
import {DevNode} from "./DeployTokenLocker.s.sol";

/// Read-only check of a deployed MOPSY V3 against this source, and the only writer of its deployment record:
///   FACTORY_V3=<address> OWNER=<Owner Safe> TREASURY=<Treasury Safe> forge script script/VerifyV3.s.sol --rpc-url elysium
///   ... WRITE_RECORD=true V3_BLOCK=<deployment block> ...  -> deployments/99901-v3.json
/// Runs DeployV3's post-deployment checks on the live contracts (bytecode of every contract against this build, wiring,
/// quote, limits, owners, Treasury Safe as LP fee recipient and guardian). Rotated roles are accepted (fresh = false).
/// The record is refused on a local development node and needs the block the factory's code first appeared in.
contract VerifyV3 is Script {
    function run() external {
        require(block.chainid == Elysium.CHAIN_ID, "not Elysium 99901");
        FairLaunchFactoryV3 factory = FairLaunchFactoryV3(vm.envAddress("FACTORY_V3"));
        require(address(factory).code.length > 0, "no code at FACTORY_V3");
        FairLaunchHook hook = factory.hook();
        address owner = vm.envAddress("OWNER");
        address treasury = vm.envAddress("TREASURY");
        DeployV3 checks = new DeployV3();
        checks.postDeploy(hook, factory, owner, treasury, address(0), address(0), false);
        require(factory.locker().feeRecipient() == treasury, "LP fee recipient is not the Treasury Safe");
        console.log("factory ", address(factory));
        console.log("hook    ", address(hook));
        console.log("launches", factory.launchCount());
        console.log("bytecode, wiring, quote, limits and owners: OK");

        if (vm.envOr("WRITE_RECORD", false)) {
            require(!DevNode.check(vm), "local development node: no deployment record");
            uint256 deployBlock = vm.envUint("V3_BLOCK");
            require(_codeAt(address(factory), deployBlock) && !_codeAt(address(factory), deployBlock - 1), "V3_BLOCK");
            string memory j = "v3";
            vm.serializeUint(j, "chainId", block.chainid);
            vm.serializeAddress(j, "factory", address(factory));
            vm.serializeBytes32(j, "factoryCodehash", address(factory).codehash);
            vm.serializeAddress(j, "hook", address(hook));
            vm.serializeBytes32(j, "hookCodehash", address(hook).codehash);
            vm.serializeAddress(j, "quote", factory.quoteAsset());
            vm.serializeAddress(j, "bonding", address(factory.bonding()));
            vm.serializeAddress(j, "locker", address(factory.locker()));
            vm.serializeAddress(j, "vault", address(factory.vault()));
            vm.serializeAddress(j, "socialVault", address(factory.socialVault()));
            vm.serializeAddress(j, "protocolFeeVault", hook.protocolVault());
            vm.serializeAddress(j, "owner", owner);
            vm.serializeAddress(j, "treasury", treasury);
            vm.serializeUint(j, "bondingStartMcap", factory.BONDING_START_MCAP());
            vm.serializeUint(j, "socialWindowFloor", factory.socialVault().windowFloor());
            vm.serializeUint(j, "verifiedAtBlock", block.number);
            string memory out = vm.serializeUint(j, "deployBlock", deployBlock);
            vm.writeJson(out, "deployments/99901-v3.json");
            console.log("wrote deployments/99901-v3.json");
        }
    }

    function _codeAt(address a, uint256 blockNumber) internal returns (bool) {
        string memory params = string.concat('["', vm.toString(a), '","', _quantity(blockNumber), '"]');
        return vm.rpc("eth_getCode", params).length > 0;
    }

    /// A JSON-RPC quantity: 0x-prefixed hex without leading zeros (as in VerifyTokenLocker).
    function _quantity(uint256 n) internal pure returns (string memory) {
        if (n == 0) return "0x0";
        bytes memory digits = "0123456789abcdef";
        bytes memory b = new bytes(64);
        uint256 len;
        for (; n > 0; n >>= 4) {
            b[len++] = digits[n & 15];
        }
        bytes memory out = new bytes(len + 2);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < len; ++i) {
            out[i + 2] = b[len - 1 - i];
        }
        return string(out);
    }
}
