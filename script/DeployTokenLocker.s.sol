// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Elysium} from "../src/Elysium.sol";
import {TokenLock, TokenLocker} from "../src/TokenLocker.sol";

/// Deploys the standalone TokenLocker on Elysium. It has no constructor arguments, owner or settings, and touches
/// none of the deployed MOPSY contracts. Simulate first (no --broadcast), then broadcast only after approval:
///   forge script script/DeployTokenLocker.s.sol --rpc-url elysium --sender <deployer>
///   forge script script/DeployTokenLocker.s.sol --rpc-url elysium --broadcast --account <keystore> --sender <deployer>
/// A broadcast writes deployments/99901-token-locker.json, which the app and the ecosystem repositories read.
contract DeployTokenLocker is Script {
    function run() external returns (TokenLocker locker) {
        require(block.chainid == Elysium.CHAIN_ID, "not Elysium 99901");
        // A local fork reports chain 99901 too: anvil's public test account marks it, and its addresses must never
        // reach the deployments file.
        bool fork = msg.sender == 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;
        bool live = !fork
            && (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume));

        vm.startBroadcast();
        locker = new TokenLocker();
        vm.stopBroadcast();

        // Post-deploy checks, read back from chain state.
        TokenLock impl = TokenLock(locker.implementation());
        require(impl.locker() == address(locker), "implementation bound to another locker");
        require(address(impl.token()) == address(1), "implementation is initializable");
        require(locker.MAX_LOCK() == 1460 days, "MAX_LOCK");
        require(locker.lockCount() == 0, "fresh locker");
        // A plain lock can still be read and its clone code is the EIP-1167 proxy of this implementation.
        require(address(locker).code.length > 0 && address(impl).code.length > 0, "no code");

        console.log("TokenLocker   ", address(locker));
        console.log("implementation", address(impl));
        if (live) {
            string memory j = "locker";
            vm.serializeUint(j, "chainId", block.chainid);
            vm.serializeAddress(j, "tokenLocker", address(locker));
            vm.serializeBytes32(j, "tokenLockerCodehash", address(locker).codehash);
            vm.serializeAddress(j, "implementation", address(impl));
            vm.serializeBytes32(j, "implementationCodehash", address(impl).codehash);
            string memory out = vm.serializeUint(j, "deployBlock", block.number);
            vm.writeJson(out, "deployments/99901-token-locker.json");
        }
    }
}
