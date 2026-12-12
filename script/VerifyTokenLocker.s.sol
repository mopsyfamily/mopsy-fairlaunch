// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Elysium} from "../src/Elysium.sol";
import {TokenLock, TokenLocker} from "../src/TokenLocker.sol";
import {DevNode} from "./DeployTokenLocker.s.sol";

/// Read-only check of a deployed TokenLocker against this source, and the only writer of its deployment record:
///   TOKEN_LOCKER=<address> forge script script/VerifyTokenLocker.s.sol --rpc-url elysium
///   ... WRITE_RECORD=true TOKEN_LOCKER_BLOCK=<deployment block> ...  -> deployments/99901-token-locker.json
/// The bytecode of both contracts must equal a fresh build of this source (immutables substituted), the implementation
/// must refuse initialization, and the locker must be ownerless by construction. The record is refused on a local
/// development node, whatever account deployed there, and needs the block the code first appeared in.
contract VerifyTokenLocker is Script {
    function run() external {
        require(block.chainid == Elysium.CHAIN_ID, "not Elysium 99901");
        TokenLocker locker = TokenLocker(vm.envAddress("TOKEN_LOCKER"));
        require(address(locker).code.length > 0, "no code at TOKEN_LOCKER");
        TokenLock impl = TokenLock(locker.implementation());

        // Same bytecode as this source. Reference copies exist only in this script's local simulation.
        TokenLocker ref = new TokenLocker();
        address refImpl = ref.implementation();
        require(
            keccak256(_swap(address(ref).code, refImpl, address(impl))) == address(locker).codehash,
            "TokenLocker bytecode differs from this source"
        );
        require(
            keccak256(_swap(refImpl.code, address(ref), address(locker))) == address(impl).codehash,
            "TokenLock bytecode differs from this source"
        );

        require(impl.locker() == address(locker), "implementation bound to another locker");
        require(address(impl.token()) == address(1), "implementation initialized");
        require(locker.MAX_LOCK() == 1460 days, "MAX_LOCK");
        try impl.initialize(IERC20(address(2)), address(3), address(3), 0, 0, 1) {
            revert("implementation accepted initialize");
        } catch {}
        console.log("TokenLocker   ", address(locker));
        console.log("implementation", address(impl));
        console.log("locks", locker.lockCount());
        console.log("bytecode, implementation lock and limits: OK");

        if (vm.envOr("WRITE_RECORD", false)) {
            require(!DevNode.check(vm), "local development node: no deployment record");
            uint256 deployBlock = vm.envUint("TOKEN_LOCKER_BLOCK");
            require(
                _codeAt(address(locker), deployBlock) && !_codeAt(address(locker), deployBlock - 1),
                "TOKEN_LOCKER_BLOCK"
            );
            string memory j = "locker";
            vm.serializeUint(j, "chainId", block.chainid);
            vm.serializeAddress(j, "tokenLocker", address(locker));
            vm.serializeBytes32(j, "tokenLockerCodehash", address(locker).codehash);
            vm.serializeAddress(j, "implementation", address(impl));
            vm.serializeBytes32(j, "implementationCodehash", address(impl).codehash);
            vm.serializeUint(j, "verifiedAtBlock", block.number);
            string memory out = vm.serializeUint(j, "deployBlock", deployBlock);
            vm.writeJson(out, "deployments/99901-token-locker.json");
            console.log("wrote deployments/99901-token-locker.json");
        }
    }

    function _codeAt(address a, uint256 blockNumber) internal returns (bool) {
        string memory params = string.concat('["', vm.toString(a), '","', _quantity(blockNumber), '"]');
        return vm.rpc("eth_getCode", params).length > 0;
    }

    /// A JSON-RPC quantity: 0x-prefixed hex without leading zeros.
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

    /// The code with every 32-byte word equal to `from` (an immutable address) replaced by `to`.
    function _swap(bytes memory code, address from, address to) internal pure returns (bytes memory out) {
        out = code;
        bytes32 f = bytes32(uint256(uint160(from)));
        bytes32 t = bytes32(uint256(uint160(to)));
        uint256 found;
        for (uint256 i; i + 32 <= out.length; ++i) {
            bytes32 w;
            assembly {
                w := mload(add(add(out, 32), i))
            }
            if (w == f) {
                assembly {
                    mstore(add(add(out, 32), i), t)
                }
                ++found;
                i += 31;
            }
        }
        require(found > 0, "immutable not found");
    }
}
