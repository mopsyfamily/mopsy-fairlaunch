// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {ProtocolLPLocker} from "../src/ProtocolLPLocker.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {BondingCurve} from "../src/BondingCurve.sol";
import {ProtocolFeeVault} from "../src/ProtocolFeeVault.sol";
import {Elysium} from "../src/Elysium.sol";

interface ISafeView {
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function getModulesPaginated(address start, uint256 pageSize) external view returns (address[] memory, address);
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

    // V1 launches pair with HYPE only, so the factory is deployed with WHYPE as its single quote asset. WHYPE is an
    // EIP-1967 transparent proxy whose admin is owned by 0xce4C…42b9 (itself an upgradeable contract). An
    // implementation change since review stops the deployment. Other markets (Kinetiq's kHYPE, vkHYPE, kmHYPE, later
    // xStocks) are added after deployment by the owner Safe with setQuoteAsset, each after its own review.
    bytes32 internal constant WHYPE_PROXY_CODEHASH = 0x5706be52f64875fee65a2cec0d80e47a23d8793cbe85d214b48445e2d05f5353;
    address internal constant WHYPE_IMPLEMENTATION = 0xf098387f303B6bBfE9dA7CB16F70639b76430542;
    address internal constant QUOTE_UPGRADE_AUTHORITY = 0xce4Ceced412aA9359840C7D52bbD99827a5d42b9;

    // Safe singletons on Elysium (canonical deterministic addresses, checked on chain). A Safe proxy stores its
    // singleton in slot 0.
    address internal constant SAFE_L2_1_4_1 = 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762;

    // A role Safe must be exactly this: the canonical SafeProxy 1.4.1 runtime pointing at SafeL2 1.4.1, with no module,
    // no guard and the canonical fallback handler (the same rules as ops/safe-check.sh).
    bytes32 internal constant SAFE_PROXY_CODEHASH = 0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c;
    address internal constant SAFE_FALLBACK_1_4_1 = 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99;
    bytes32 private constant SAFE_GUARD_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;
    bytes32 private constant SAFE_FALLBACK_SLOT = 0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;
    address private constant SAFE_SENTINEL = address(1);

    bytes32 private constant EIP1967_IMPL = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    struct Plan {
        address deployer;
        address owner;
        address treasury; // receives every protocol fee, immutably, via the ProtocolFeeVault: a Safe, apart from the owner
        bool allowEoaOwner; // owner should be a multisig; an EOA only for rehearsals, explicitly
        bool allowNonSafeOwner; // a contract owner should be a Safe; any other multisig only explicitly
        bool allowNonSafeTreasury; // the treasury should be a Safe; anything else only for rehearsals, explicitly
        uint256 minDeployerBalance;
        address feeVault; // the ProtocolFeeVault: predicted, or (reuseFeeVault) the one already deployed
        bool reuseFeeVault; // v2 reuses the deployed fee vault: it must already exist and match this build
        address socialVault; // predicted
        address hook; // predicted
        address factory; // predicted
        Roles roles;
    }

    /// v2 roles. All rotatable by the owner Safe; all must differ from each other and from the other parties.
    struct Roles {
        address lpCollector; // the Admin Wallet: the only address that can trigger an LP fee collection
        address lpRecipient; // the Recipient Wallet: receives every collected LP fee
        address attester; // signs social-fee claim authorizations (server key)
        address guardian; // vetoes attester rotations, pauses and alone resumes social claims: the Treasury Safe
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
        address[] memory ownerSigners;
        if (p.owner.code.length > 0 && !p.allowNonSafeOwner) {
            ownerSigners = _checkSafe(p.owner, "owner", p.deployer);
            for (uint256 i; i < ownerSigners.length; i++) {
                require(ownerSigners[i] != p.treasury, "owner: the treasury is a Safe signer");
            }
        }
        // The treasury can never be changed after deployment: it must be a Safe the team controls.
        require(p.treasury != address(0), "treasury: zero address");
        require(p.treasury != p.owner, "treasury: must differ from the owner");
        require(p.treasury != p.deployer, "treasury: must differ from the deployer");
        require(!_isInfrastructure(p.treasury), "treasury: is a protocol or Uniswap contract");
        require(
            p.treasury != p.hook && p.treasury != p.factory && p.treasury != p.feeVault,
            "treasury: is the hook, the factory or the fee vault"
        );
        if (!p.allowNonSafeTreasury) {
            require(p.treasury.code.length > 0, "treasury: not a contract (use a Safe, or ALLOW_NON_SAFE_TREASURY)");
            _checkSafe(p.treasury, "treasury", p.deployer);
        }

        require(p.deployer.balance >= p.minDeployerBalance, "deployer: balance below MIN_DEPLOYER_BALANCE");
        require(p.hook.code.length == 0, "plan: predicted hook address already has code");
        require(p.factory.code.length == 0, "plan: predicted factory address already has code");
        require(p.socialVault.code.length == 0, "plan: predicted social vault address already has code");
        if (p.reuseFeeVault) {
            require(p.feeVault.code.length > 0, "fee vault: FEE_VAULT has no code");
            require(matchesArtifact(p.feeVault, "ProtocolFeeVault"), "fee vault: FEE_VAULT differs from this build");
            require(
                ProtocolFeeVault(p.feeVault).treasury() == p.treasury, "fee vault: FEE_VAULT treasury is not TREASURY"
            );
            require(address(ProtocolFeeVault(p.feeVault).whype()) == Elysium.WHYPE, "fee vault: FEE_VAULT whype");
        } else {
            require(p.feeVault.code.length == 0, "plan: predicted fee vault address already has code");
        }
        _checkRoles(p);
        _checkGuardian(p, ownerSigners);
        require(uint160(p.hook) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "plan: hook address flags wrong");
    }

    /// The quote assets a V1 factory is constructed with: WHYPE only (V1 launches pair with HYPE).
    function v1QuoteAssets() internal pure returns (address[] memory q) {
        q = new address[](1);
        q[0] = Elysium.WHYPE;
    }

    /// WHYPE, the one V1 quote asset: code, implementation, symbol and decimals as reviewed.
    function checkQuoteAssets() internal view {
        address whype = Elysium.WHYPE;
        require(whype.codehash == WHYPE_PROXY_CODEHASH, "quotes: WHYPE proxy code changed");
        require(_slotAddress(whype, EIP1967_IMPL) == WHYPE_IMPLEMENTATION, "quotes: WHYPE implementation upgraded");
        _symbol(whype, "WHYPE");
    }

    // ───────────────────────── after ─────────────────────────

    /// Wiring, ownership and bytecode of a deployment. `fresh` also requires no launches yet and the roles as planned
    /// (an existing deployment may have rotated them; then only their presence is checked).
    function postDeploy(
        FairLaunchHook hook,
        FairLaunchFactory factory,
        address owner,
        address treasury,
        Roles memory roles,
        bool fresh
    ) internal view {
        ProtocolFeeVault feeVault = ProtocolFeeVault(hook.protocolVault());
        require(block.chainid == Elysium.CHAIN_ID, "chain: not Elysium mainnet (99901)");
        ProtocolLPLocker locker = factory.locker();
        VestingVault vault = factory.vault();
        SocialFeeVault social = factory.socialVault();

        // Bytecode: each runtime equals this build's artifact, with only the immutable slots allowed to differ.
        require(matchesArtifact(address(factory), "FairLaunchFactory"), "bytecode: factory differs from this build");
        require(matchesArtifact(address(hook), "FairLaunchHook"), "bytecode: hook differs from this build");
        require(matchesArtifact(address(locker), "ProtocolLPLocker"), "bytecode: locker differs from this build");
        require(matchesArtifact(address(social), "SocialFeeVault"), "bytecode: social vault differs from this build");
        require(matchesArtifact(address(vault), "VestingVault"), "bytecode: vault differs from this build");
        require(matchesArtifact(address(feeVault), "ProtocolFeeVault"), "bytecode: fee vault differs from this build");

        // Wiring: every immutable points where it should.
        require(uint160(address(hook)) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "hook: address flags wrong");
        require(address(hook.poolManager()) == Elysium.POOL_MANAGER, "hook: poolManager");
        require(hook.factory() == address(factory), "hook: factory");
        require(hook.MAX_FEE_BPS() == 500, "hook: fee cap");
        require(hook.PROTOCOL_FEE_BPS() == 40, "hook: protocol fee");
        require(hook.whype() == Elysium.WHYPE, "hook: whype");
        require(address(feeVault.whype()) == Elysium.WHYPE, "fee vault: whype");
        require(feeVault.treasury() == treasury, "fee vault: treasury is not TREASURY");
        require(address(factory.hook()) == address(hook), "factory: hook");
        require(address(factory.poolManager()) == Elysium.POOL_MANAGER, "factory: poolManager");
        require(address(factory.positionManager()) == Elysium.POSITION_MANAGER, "factory: positionManager");
        require(address(factory.permit2()) == Elysium.PERMIT2, "factory: permit2");
        require(locker.factory() == address(factory), "locker: factory");
        require(address(locker.positionManager()) == Elysium.POSITION_MANAGER, "locker: positionManager");
        require(vault.factory() == address(factory), "vault: factory");
        require(social.factory() == address(factory), "social vault: factory");
        require(social.hook() == address(hook), "social vault: hook");
        require(address(social.whype()) == Elysium.WHYPE, "social vault: whype");
        require(social.MAX_AUTH_TTL() == 15 minutes, "social vault: auth TTL");
        {
            // The claim domain the web attester signs for (web/src/lib/server/claimAuth.ts).
            (, string memory dName, string memory dVersion, uint256 dChain, address dVault,,) = social.eip712Domain();
            require(
                keccak256(bytes(dName)) == keccak256("MOPSY Social Fees")
                    && keccak256(bytes(dVersion)) == keccak256("1") && dChain == block.chainid
                    && dVault == address(social),
                "social vault: EIP-712 domain"
            );
        }

        _checkBonding(factory, hook, fresh);

        // Ownership: the owner is set directly, with no transfer pending.
        require(factory.owner() == owner, "owner: factory owner is not OWNER");
        require(factory.pendingOwner() == address(0), "owner: an ownership transfer is pending");
        require(locker.owner() == owner, "owner: locker owner is not OWNER");
        require(locker.pendingOwner() == address(0), "owner: a locker ownership transfer is pending");
        require(social.owner() == owner, "owner: social vault owner is not OWNER");
        require(social.pendingOwner() == address(0), "owner: a social vault ownership transfer is pending");
        require(locker.collector() != address(0) && locker.feeRecipient() != address(0), "locker: roles unset");
        require(social.attester() != address(0), "social vault: attester unset");
        require(
            social.guardian() != address(0) && social.guardian() != owner, "social vault: guardian unset or the owner"
        );
        require(social.ATTESTER_DELAY() == 48 hours, "social vault: attester delay");
        require(
            social.WINDOW() == 24 hours && social.WINDOW_BPS() == 2_000 && social.WINDOW_FLOOR() == 10 ether,
            "social vault: claim limit"
        );

        require(factory.isQuoteAsset(Elysium.WHYPE), "quotes: WHYPE is not enabled");
        if (fresh) {
            // A fresh V1 deployment enables WHYPE and nothing else. Later markets are the owner's call, so an
            // existing deployment (fresh = false) may have more.
            address[] memory other = Elysium.quoteAssets();
            for (uint256 i; i < other.length; ++i) {
                if (other[i] != Elysium.WHYPE) {
                    require(!factory.isQuoteAsset(other[i]), "quotes: only WHYPE may be enabled at V1 deployment");
                }
            }
            require(factory.launchCount() == 0, "factory: launches exist");
            require(vault.scheduleCount() == 0, "vault: schedules exist");
            require(locker.collector() == roles.lpCollector, "locker: collector is not LP_COLLECTOR");
            require(locker.feeRecipient() == roles.lpRecipient, "locker: fee recipient is not LP_RECIPIENT");
            require(social.attester() == roles.attester, "social vault: attester is not ATTESTER");
            require(!social.claimsPaused(), "social vault: claims paused at deployment");
            require(social.guardian() == roles.guardian, "social vault: guardian is not GUARDIAN");
            require(social.pendingAttester() == address(0), "social vault: attester rotation pending at deployment");
        }
    }

    /// The bonding curve: this build's code, wired to this factory, hook and WHYPE, and able to pay the hook its fees.
    function _checkBonding(FairLaunchFactory factory, FairLaunchHook hook, bool fresh) private view {
        BondingCurve bonding = factory.bonding();
        require(matchesArtifact(address(bonding), "BondingCurve"), "bytecode: bonding curve differs from this build");
        require(bonding.factory() == address(factory), "bonding: factory");
        require(address(bonding.hook()) == address(hook), "bonding: hook");
        require(bonding.whype() == Elysium.WHYPE, "bonding: whype");
        require(
            IERC20Metadata(Elysium.WHYPE).allowance(address(bonding), address(hook)) == type(uint256).max,
            "bonding: hook allowance"
        );
        if (fresh) require(bonding.totalReserves() == 0, "bonding: reserves exist");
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

    function _isInfrastructure(address a) internal pure returns (bool) {
        return a == Elysium.POOL_MANAGER || a == Elysium.POSITION_MANAGER || a == Elysium.PERMIT2
            || a == Elysium.CREATE2_DEPLOYER || a == Elysium.WHYPE || a == Elysium.KHYPE || a == Elysium.VKHYPE
            || a == Elysium.KMHYPE || a == 0x000000000000000000000000000000000000dEaD;
    }

    /// The owner Safe must run a canonical Safe singleton, need at least two signatures, and not count the
    /// deployer among its signers (the deployer key is hot and is retired after deployment).
    /// The treasury Safe: canonical singleton, at least two signatures, and neither the deployer nor the owner Safe
    /// among its signers.
    /// v2 roles: all set, all distinct, none of them a party that must stay separate or a protocol/Uniswap contract.
    function _checkRoles(Plan memory p) private pure {
        address[3] memory r = [p.roles.lpCollector, p.roles.lpRecipient, p.roles.attester];
        string[3] memory n = ["roles: LP_COLLECTOR", "roles: LP_RECIPIENT", "roles: ATTESTER"];
        for (uint256 i; i < 3; ++i) {
            require(r[i] != address(0), string.concat(n[i], " is the zero address"));
            require(!_isInfrastructure(r[i]), string.concat(n[i], " is a protocol or Uniswap contract"));
            require(
                r[i] != p.deployer && r[i] != p.owner && r[i] != p.treasury,
                string.concat(n[i], " must differ from the deployer, the owner and the treasury")
            );
            require(
                r[i] != p.hook && r[i] != p.factory && r[i] != p.feeVault && r[i] != p.socialVault,
                string.concat(n[i], " is a MOPSY contract")
            );
            for (uint256 j = i + 1; j < 3; ++j) {
                require(r[i] != r[j], "roles: LP_COLLECTOR, LP_RECIPIENT and ATTESTER must all differ");
            }
        }
    }

    /// The guardian is a second party next to the owner: never the owner, the deployer or another role. It may be the
    /// treasury (the approved choice on mainnet) and must be a contract (a Safe) unless the owner may be an EOA too.
    /// The guardian (the Treasury Safe on mainnet) is a second party: never the owner, the deployer or another role,
    /// a strict Safe, and with no signer in common with the owner Safe. LP_RECIPIENT must be a strict Safe too.
    function _checkGuardian(Plan memory p, address[] memory ownerSigners) private view {
        address g = p.roles.guardian;
        require(g != address(0), "roles: GUARDIAN is the zero address");
        require(!_isInfrastructure(g), "roles: GUARDIAN is a protocol or Uniswap contract");
        require(g != p.owner && g != p.deployer, "roles: GUARDIAN must differ from the owner and the deployer");
        require(
            g != p.roles.lpCollector && g != p.roles.lpRecipient && g != p.roles.attester,
            "roles: GUARDIAN must differ from LP_COLLECTOR, LP_RECIPIENT and ATTESTER"
        );
        require(
            g != p.hook && g != p.factory && g != p.feeVault && g != p.socialVault,
            "roles: GUARDIAN is a MOPSY contract"
        );
        if (p.allowNonSafeTreasury) return; // rehearsals only: the broadcast refuses every ALLOW_* override
        address[] memory gs = _checkSafe(g, "guardian", p.deployer);
        for (uint256 i; i < gs.length; i++) {
            for (uint256 j; j < ownerSigners.length; j++) {
                require(gs[i] != ownerSigners[j], "guardian: shares a signer with the owner Safe");
            }
        }
        _checkSafe(p.roles.lpRecipient, "LP_RECIPIENT", p.deployer);
    }

    /// `a` is a canonical Safe 1.4.1 proxy on SafeL2 1.4.1 with threshold >= 2 of more signers than the threshold (one
    /// lost signer can't lock it), no module, no guard, the canonical fallback handler, and the deployer not a signer.
    function _checkSafe(address a, string memory label, address deployer) internal view returns (address[] memory s) {
        require(a.codehash == SAFE_PROXY_CODEHASH, string.concat(label, ": not a canonical Safe 1.4.1 proxy"));
        require(
            _slotAddress(a, bytes32(0)) == SAFE_L2_1_4_1, string.concat(label, ": Safe singleton is not SafeL2 1.4.1")
        );
        s = ISafeView(a).getOwners();
        uint256 t = ISafeView(a).getThreshold();
        require(t >= 2, string.concat(label, ": Safe threshold below 2"));
        require(s.length > t, string.concat(label, ": losing one signer would lock the Safe"));
        (address[] memory modules,) = ISafeView(a).getModulesPaginated(SAFE_SENTINEL, 1);
        require(modules.length == 0, string.concat(label, ": Safe has a module"));
        require(_slotAddress(a, SAFE_GUARD_SLOT) == address(0), string.concat(label, ": Safe has a guard"));
        require(
            _slotAddress(a, SAFE_FALLBACK_SLOT) == SAFE_FALLBACK_1_4_1,
            string.concat(label, ": Safe fallback handler is not canonical 1.4.1")
        );
        for (uint256 i; i < s.length; i++) {
            require(s[i] != deployer, string.concat(label, ": the deployer is a Safe signer"));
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
