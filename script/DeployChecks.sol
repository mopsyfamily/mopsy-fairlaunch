// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {PermanentLPLocker} from "../src/PermanentLPLocker.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {Elysium} from "../src/Elysium.sol";

interface IBeacon {
    function implementation() external view returns (address);
}

interface IPosmWiring {
    function poolManager() external view returns (address);
    function permit2() external view returns (address);
    function WETH9() external view returns (address);
}

/// Pre- and post-deployment checks for Elysium mainnet, shared by Deploy.s.sol, Verify.s.sol and the tests.
/// Every check reverts with a message naming what is wrong; nothing here sends a transaction.
library DeployChecks {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // ── Pinned on Elysium mainnet, block 13,774,530 (2026-11-30). A mismatch means the dependency changed
    // and must be reviewed again before deploying; update these constants only after that review.
    bytes32 internal constant POOL_MANAGER_CODEHASH =
        0xbb5fb2091cfd38e71f56d14a2b6b5e71a22ac2b8e5881faa422ccf92b40df7a1;
    bytes32 internal constant POSITION_MANAGER_CODEHASH =
        0xad189c3ce2621a5f4953f3f3c08bc25f6bfb514b5b8b2ec427d23902342c94e7;
    bytes32 internal constant PERMIT2_CODEHASH = 0xecc8810a534829aab9326a3f868a21ed05f1c62b57dcc82429c8a78b3a27cfdc;
    bytes32 internal constant CREATE2_DEPLOYER_CODEHASH =
        0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989;

    // Quote assets are all upgradeable. WHYPE: EIP-1967 transparent proxy. kHYPE, vkHYPE, kmHYPE: beacon proxies on
    // one beacon. Both the WHYPE proxy admin and the beacon are owned by 0xce4C…42b9 (itself an upgradeable
    // contract). An implementation change since review stops the deployment.
    bytes32 internal constant WHYPE_PROXY_CODEHASH = 0x5706be52f64875fee65a2cec0d80e47a23d8793cbe85d214b48445e2d05f5353;
    address internal constant WHYPE_IMPLEMENTATION = 0xf098387f303B6bBfE9dA7CB16F70639b76430542;
    bytes32 internal constant KINETIQ_PROXY_CODEHASH =
        0x487e3e7ba0f6ef76ccd39c373954f0edcdfe15c8817bdca4ef73f6df3963e694;
    address internal constant KINETIQ_BEACON = 0x659f40EFD07d70224B7Ac61E4721F6f3E11B625E;
    address internal constant KINETIQ_IMPLEMENTATION = 0xbD080eeF044a3E6226757487C5cef33568AfEfD6;
    address internal constant QUOTE_UPGRADE_AUTHORITY = 0xce4Ceced412aA9359840C7D52bbD99827a5d42b9;

    // Safe singletons on Elysium (canonical deterministic addresses, checked on chain). A Safe proxy stores its
    // singleton in slot 0.
    address internal constant SAFE_L2_1_4_1 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;
    address internal constant SAFE_1_4_1 = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address internal constant SAFE_L2_1_3_0 = 0x3E5c63644E683549055b9Be8653de26E0B4CD36E;
    address internal constant SAFE_1_3_0 = 0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552;

    bytes32 private constant EIP1967_IMPL = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 private constant EIP1967_BEACON = 0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50;

    struct Plan {
        address deployer;
        address owner;
        address treasury; // optional (0): an operations address kept apart from the owner; contracts never use it
        bool allowEoaOwner; // owner should be a multisig; an EOA only for rehearsals, explicitly
        bool allowNonSafeOwner; // a contract owner should be a Safe; any other multisig only explicitly
        uint256 minDeployerBalance;
        address hook; // predicted
        address factory; // predicted
    }

    // ───────────────────────── before ─────────────────────────

    function preDeploy(Plan memory p) internal view {
        require(block.chainid == Elysium.CHAIN_ID, "chain: not Elysium mainnet (99901)");

        require(Elysium.POOL_MANAGER.codehash == POOL_MANAGER_CODEHASH, "dependency: PoolManager code changed");
        require(
            Elysium.POSITION_MANAGER.codehash == POSITION_MANAGER_CODEHASH, "dependency: PositionManager code changed"
        );
        require(Elysium.PERMIT2.codehash == PERMIT2_CODEHASH, "dependency: Permit2 code changed");
        require(Elysium.CREATE2_DEPLOYER.codehash == CREATE2_DEPLOYER_CODEHASH, "dependency: CREATE2 deployer missing");
        IPosmWiring posm = IPosmWiring(Elysium.POSITION_MANAGER);
        require(posm.poolManager() == Elysium.POOL_MANAGER, "dependency: PositionManager.poolManager mismatch");
        require(posm.permit2() == Elysium.PERMIT2, "dependency: PositionManager.permit2 mismatch");
        require(posm.WETH9() == Elysium.WHYPE, "dependency: PositionManager.WETH9 is not WHYPE");

        checkQuoteAssets();

        require(p.owner != address(0), "owner: zero address");
        require(p.owner != p.deployer, "owner: must differ from the deployer");
        require(!_isInfrastructure(p.owner), "owner: is a protocol or Uniswap contract");
        require(
            p.allowEoaOwner || p.owner.code.length > 0, "owner: not a contract (use a multisig, or ALLOW_EOA_OWNER)"
        );
        if (p.owner.code.length > 0) _checkSafeOwner(p);
        if (p.treasury != address(0)) {
            require(p.treasury != p.owner, "treasury: must differ from the owner");
            require(p.treasury != p.deployer, "treasury: must differ from the deployer");
            require(!_isInfrastructure(p.treasury), "treasury: is a protocol or Uniswap contract");
        }

        require(p.deployer.balance >= p.minDeployerBalance, "deployer: balance below MIN_DEPLOYER_BALANCE");
        require(p.hook.code.length == 0, "plan: predicted hook address already has code");
        require(p.factory.code.length == 0, "plan: predicted factory address already has code");
        require(uint160(p.hook) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "plan: hook address flags wrong");
    }

    /// The four quote assets the factory is constructed with: code, implementation, symbol and decimals as reviewed.
    function checkQuoteAssets() internal view {
        address[] memory q = Elysium.quoteAssets();
        require(q.length == 4, "quotes: list changed");
        require(q[0].codehash == WHYPE_PROXY_CODEHASH, "quotes: WHYPE proxy code changed");
        require(_slotAddress(q[0], EIP1967_IMPL) == WHYPE_IMPLEMENTATION, "quotes: WHYPE implementation upgraded");
        _symbol(q[0], "WHYPE");
        string[3] memory sym = ["kHYPE", "vkHYPE", "kmHYPE"];
        for (uint256 i = 1; i < 4; ++i) {
            require(q[i].codehash == KINETIQ_PROXY_CODEHASH, "quotes: Kinetiq proxy code changed");
            require(_slotAddress(q[i], EIP1967_BEACON) == KINETIQ_BEACON, "quotes: Kinetiq beacon changed");
            _symbol(q[i], sym[i - 1]);
        }
        require(
            IBeacon(KINETIQ_BEACON).implementation() == KINETIQ_IMPLEMENTATION,
            "quotes: Kinetiq implementation upgraded"
        );
    }

    // ───────────────────────── after ─────────────────────────

    /// Wiring, ownership and bytecode of a deployment. `fresh` also requires no launches yet.
    function postDeploy(FairLaunchHook hook, FairLaunchFactory factory, address owner, bool fresh) internal view {
        require(block.chainid == Elysium.CHAIN_ID, "chain: not Elysium mainnet (99901)");
        PermanentLPLocker locker = factory.locker();
        VestingVault vault = factory.vault();

        // Bytecode: each runtime equals this build's artifact, with only the immutable slots allowed to differ.
        require(matchesArtifact(address(factory), "FairLaunchFactory"), "bytecode: factory differs from this build");
        require(matchesArtifact(address(hook), "FairLaunchHook"), "bytecode: hook differs from this build");
        require(matchesArtifact(address(locker), "PermanentLPLocker"), "bytecode: locker differs from this build");
        require(matchesArtifact(address(vault), "VestingVault"), "bytecode: vault differs from this build");

        // Wiring: every immutable points where it should.
        require(uint160(address(hook)) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "hook: address flags wrong");
        require(address(hook.poolManager()) == Elysium.POOL_MANAGER, "hook: poolManager");
        require(hook.factory() == address(factory), "hook: factory");
        require(hook.MAX_FEE_BPS() == 500, "hook: fee cap");
        require(address(factory.hook()) == address(hook), "factory: hook");
        require(address(factory.poolManager()) == Elysium.POOL_MANAGER, "factory: poolManager");
        require(address(factory.positionManager()) == Elysium.POSITION_MANAGER, "factory: positionManager");
        require(address(factory.permit2()) == Elysium.PERMIT2, "factory: permit2");
        require(locker.factory() == address(factory), "locker: factory");
        require(address(locker.positionManager()) == Elysium.POSITION_MANAGER, "locker: positionManager");
        require(vault.factory() == address(factory), "vault: factory");

        // Ownership: the owner is set directly, with no transfer pending.
        require(factory.owner() == owner, "owner: factory owner is not OWNER");
        require(factory.pendingOwner() == address(0), "owner: an ownership transfer is pending");

        address[] memory q = Elysium.quoteAssets();
        for (uint256 i; i < q.length; ++i) {
            require(factory.isQuoteAsset(q[i]), "quotes: a reviewed quote asset is not enabled");
        }
        if (fresh) {
            require(factory.launchCount() == 0, "factory: launches exist");
            require(vault.scheduleCount() == 0, "vault: schedules exist");
        }
    }

    /// Runtime code at `at` equals the compiled artifact `name`, except inside the artifact's immutable slots.
    /// Reads out/<name>.sol/<name>.json, so the comparison is against exactly this build.
    function matchesArtifact(address at, string memory name) internal view returns (bool) {
        string memory json = vm.readFile(string.concat("out/", name, ".sol/", name, ".json"));
        bytes memory want = vm.parseJsonBytes(json, ".deployedBytecode.object");
        bytes memory have = at.code;
        if (want.length != have.length) return false;
        string memory refs = ".deployedBytecode.immutableReferences";
        if (vm.keyExistsJson(json, refs)) {
            string[] memory ids = vm.parseJsonKeys(json, refs);
            for (uint256 i; i < ids.length; ++i) {
                Ref[] memory r = abi.decode(vm.parseJson(json, string.concat(refs, ".", ids[i])), (Ref[]));
                for (uint256 j; j < r.length; ++j) {
                    for (uint256 k; k < r[j].length; ++k) {
                        have[r[j].start + k] = 0;
                        want[r[j].start + k] = 0;
                    }
                }
            }
        }
        return keccak256(have) == keccak256(want);
    }

    struct Ref {
        uint256 length; // JSON keys decode in alphabetical order
        uint256 start;
    }

    // ───────────────────────── helpers ─────────────────────────

    function _isInfrastructure(address a) private pure returns (bool) {
        return a == Elysium.POOL_MANAGER || a == Elysium.POSITION_MANAGER || a == Elysium.PERMIT2
            || a == Elysium.CREATE2_DEPLOYER || a == Elysium.WHYPE || a == Elysium.KHYPE || a == Elysium.VKHYPE
            || a == Elysium.KMHYPE || a == 0x000000000000000000000000000000000000dEaD;
    }

    /// The owner Safe must run a canonical Safe singleton, need at least two signatures, and not count the
    /// deployer among its signers (the deployer key is hot and is retired after deployment).
    function _checkSafeOwner(Plan memory p) private view {
        (bool ok, bytes memory ret) = p.owner.staticcall(abi.encodeWithSignature("getThreshold()"));
        if (!ok || ret.length != 32) {
            require(p.allowNonSafeOwner, "owner: not a Safe (use a Safe, or ALLOW_NON_SAFE_OWNER)");
            return;
        }
        address singleton = _slotAddress(p.owner, bytes32(0));
        require(
            singleton == SAFE_L2_1_4_1 || singleton == SAFE_1_4_1 || singleton == SAFE_L2_1_3_0
                || singleton == SAFE_1_3_0,
            "owner: Safe singleton is not a canonical Safe"
        );
        require(abi.decode(ret, (uint256)) >= 2, "owner: Safe threshold below 2");
        (, bytes memory list) = p.owner.staticcall(abi.encodeWithSignature("getOwners()"));
        address[] memory signers = abi.decode(list, (address[]));
        for (uint256 i; i < signers.length; i++) {
            require(signers[i] != p.deployer, "owner: the deployer is a Safe signer");
            require(signers[i] != p.treasury, "owner: the treasury is a Safe signer");
        }
    }

    function _slotAddress(address a, bytes32 slot) private view returns (address) {
        return address(uint160(uint256(vm.load(a, slot))));
    }

    function _symbol(address token, string memory want) private view {
        require(keccak256(bytes(IERC20Metadata(token).symbol())) == keccak256(bytes(want)), "quotes: symbol changed");
        require(IERC20Metadata(token).decimals() == 18, "quotes: decimals changed");
    }
}
