// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";

/// Elysium mainnet (chain 99901) addresses, each checked on chain on 2026-11-30 (block ~13,494,537).
library Elysium {
    uint256 internal constant CHAIN_ID = 99901;

    // Uniswap v4 (PositionManager.poolManager() == POOL_MANAGER; name "Uniswap v4 Positions NFT").
    address internal constant POOL_MANAGER = 0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1;
    address internal constant POSITION_MANAGER = 0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518;
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    // Quote assets. WHYPE = PositionManager.WETH9() and Elysium docs "canonical".
    address internal constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;
    // Kinetiq tokens on Elysium (kinetiq.xyz/docs/contracts-and-audits). All are upgradeable proxies.
    address internal constant KHYPE = 0x248888D396A546A69A188f3Deb476964e581E9d0;
    address internal constant VKHYPE = 0x119e8ab9F722295DC32F284Ef8D4cf95671C485E;
    address internal constant KMHYPE = 0xa60a69b0508500a0181C299Ba4EAC4B81E19aC96;
    // Revalidated 2026-12-02 at block 15,152,052 (docs/QUOTE-ASSETS.md): kHYPE has real v4 liquidity (~9,143 in the
    // PoolManager); vkHYPE and kmHYPE have a total supply of 0.01 each, so they are not usable markets. None is enabled:
    // the hook takes protocol fees in WHYPE only (V1).
    // xStocks: not deployed on Elysium (xStocks assets API, 2026-12-02: 11 chains, none is Elysium). No address here.

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
        | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG;

    function quoteAssets() internal pure returns (address[] memory q) {
        q = new address[](4);
        q[0] = WHYPE;
        q[1] = KHYPE;
        q[2] = VKHYPE;
        q[3] = KMHYPE;
    }

    /// CREATE2 salt giving `deployer` a hook address whose low 14 bits equal HOOK_FLAGS.
    function mineSalt(address deployer, bytes32 initCodeHash) internal pure returns (bytes32 salt, address hook) {
        for (uint256 i; i < 1_000_000; ++i) {
            hook = address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, bytes32(i), initCodeHash))))
            );
            if (uint160(hook) & Hooks.ALL_HOOK_MASK == HOOK_FLAGS) return (bytes32(i), hook);
        }
        revert("no salt");
    }
}
