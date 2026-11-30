// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {Elysium} from "../src/Elysium.sol";

/// SOREYA (soreya.family) deployment for Elysium mainnet.
/// Simulate (safe, nothing sent):
///   $env:OWNER="0x..."; forge script script/Deploy.s.sol --rpc-url elysium --sender <deployer>
/// Broadcasting refuses unless SOREYA_DEPLOY_APPROVED=99901 is set. Do not set it without sign-off.
contract Deploy is Script {
    function run() external returns (FairLaunchHook hook, FairLaunchFactory factory) {
        require(block.chainid == Elysium.CHAIN_ID, "Elysium mainnet only");
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            require(
                keccak256(bytes(vm.envOr("SOREYA_DEPLOY_APPROVED", string("")))) == keccak256("99901"),
                "needs SOREYA_DEPLOY_APPROVED=99901"
            );
        }
        address owner = vm.envAddress("OWNER");
        require(owner != msg.sender, "owner must differ from deployer");

        // tx 1 (nonce n): hook via the CREATE2 deployer proxy. tx 2 (nonce n+1): factory.
        address predicted = vm.computeCreateAddress(msg.sender, vm.getNonce(msg.sender) + 1);
        bytes32 initHash =
            keccak256(abi.encodePacked(type(FairLaunchHook).creationCode, abi.encode(Elysium.POOL_MANAGER, predicted)));
        (bytes32 salt, address hookAddr) = Elysium.mineSalt(Elysium.CREATE2_DEPLOYER, initHash);

        vm.startBroadcast();
        hook = new FairLaunchHook{salt: salt}(IPoolManager(Elysium.POOL_MANAGER), predicted);
        factory = new FairLaunchFactory(
            owner,
            IPoolManager(Elysium.POOL_MANAGER),
            IPositionManager(Elysium.POSITION_MANAGER),
            IAllowanceTransfer(Elysium.PERMIT2),
            hook,
            Elysium.quoteAssets()
        );
        vm.stopBroadcast();

        require(address(hook) == hookAddr && address(factory) == predicted, "address prediction failed");
        console.log("hook   ", address(hook));
        console.log("factory", address(factory));
        console.log("locker ", address(factory.locker()));
        console.log("vault  ", address(factory.vault()));
    }
}
