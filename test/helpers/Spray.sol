// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Test-only: seeds many holders in one transaction (keeper stress tests, web/e2e/stress-payouts.spec.ts).
/// Holder i is address(base + i): keyless addresses that never sign anything.
contract Spray {
    function spray(IERC20 token, uint160 base, uint256 from, uint256 n, uint256 each) external {
        for (uint256 i = from; i < from + n; ++i) {
            token.transferFrom(msg.sender, address(base + uint160(i)), each);
        }
    }
}
