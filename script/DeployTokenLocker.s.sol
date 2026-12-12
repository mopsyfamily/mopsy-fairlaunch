// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {Vm, VmSafe} from "forge-std/Vm.sol";
import {Elysium} from "../src/Elysium.sol";
import {TokenLock, TokenLocker} from "../src/TokenLocker.sol";

/// Is the RPC a local development node (anvil, Hardhat, Ganache)? A fork of Elysium reports chain 99901 like the real
/// network, whatever account deploys on it; its client version does not.
library DevNode {
    function check(Vm vm) internal returns (bool) {
        bytes memory v = bytes(abi.decode(vm.rpc("web3_clientVersion", "[]"), (string)));
        return _starts(v, "anvil") || _starts(v, "HardhatNetwork") || _starts(v, "Ganache");
    }

    function _starts(bytes memory v, bytes memory p) private pure returns (bool) {
        if (v.length < p.length) return false;
        for (uint256 i; i < p.length; ++i) {
            if (v[i] != p[i]) return false;
        }
        return true;
    }
}

/// Deploys the standalone TokenLocker on Elysium. No constructor arguments, owner or settings, and it touches none of
/// the deployed MOPSY contracts.
///   Simulate:   forge script script/DeployTokenLocker.s.sol --rpc-url elysium --sender <deployer>
///   Broadcast:  TOKEN_LOCKER_DEPLOY_APPROVED=99901 forge script ... --broadcast --account <keystore> --sender <deployer>
/// A broadcast to anything but a local development node refuses to run without TOKEN_LOCKER_DEPLOY_APPROVED=99901.
/// This script writes no deployment record: a simulation can't prove the transaction was mined. Once it is,
/// script/VerifyTokenLocker.s.sol reads the contract back from the chain and writes the record.
contract DeployTokenLocker is Script {
    function run() external returns (TokenLocker locker) {
        require(block.chainid == Elysium.CHAIN_ID, "not Elysium 99901");
        bool broadcast =
            vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        bool dev = DevNode.check(vm);
        if (broadcast && !dev) {
            require(
                keccak256(bytes(vm.envOr("TOKEN_LOCKER_DEPLOY_APPROVED", string("")))) == keccak256("99901"),
                "mainnet broadcast needs TOKEN_LOCKER_DEPLOY_APPROVED=99901"
            );
        }
        console.log(dev ? "node: local development node" : "node: Elysium");
        console.log("deployer", msg.sender, "nonce", vm.getNonce(msg.sender));

        vm.startBroadcast();
        locker = new TokenLocker();
        vm.stopBroadcast();

        TokenLock impl = TokenLock(locker.implementation());
        require(impl.locker() == address(locker), "implementation bound to another locker");
        require(address(impl.token()) == address(1), "implementation is initializable");
        require(locker.MAX_LOCK() == 1460 days, "MAX_LOCK");
        require(locker.lockCount() == 0, "fresh locker");
        console.log("TokenLocker   ", address(locker));
        console.log("implementation", address(impl));
    }
}
