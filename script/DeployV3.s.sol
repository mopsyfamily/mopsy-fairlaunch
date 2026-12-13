// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {FairLaunchFactoryV3} from "../src/FairLaunchFactoryV3.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {ProtocolFeeVault} from "../src/ProtocolFeeVault.sol";
import {ProtocolLPLocker} from "../src/ProtocolLPLocker.sol";
import {SocialFeeVaultV3} from "../src/SocialFeeVaultV3.sol";
import {BondingCurveV3} from "../src/BondingCurveV3.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";
import {DeployChecks} from "./DeployChecks.sol";

/// MOPSY V3 (TOKEN/MOPSY) deployment for Elysium mainnet. V2 and its contracts are not touched. Transactions from the
/// deployer: the SocialFeeVaultV3 (nonce n), the hook through the CREATE2 deployer with a mined salt (n + 1), the
/// factory (n + 2), which creates the LP locker, the vesting vault and the bonding curve in its constructor.
/// The live ProtocolFeeVault (treasury = the Treasury Safe) is reused. The Treasury Safe also receives the V3 LP fees
/// and is the social vault's guardian; the Owner Safe owns the LP locker and the social vault.
///
/// Dry run (sends nothing; prints the plan):
///   OWNER, TREASURY, LP_COLLECTOR, ATTESTER set; forge script script/DeployV3.s.sol --rpc-url elysium --sender <deployer>
/// Rehearsal on a local anvil fork (real Safes, anvil's test account as deployer):
///   anvil --fork-url https://rpc.elysium.kinetiq.xyz --chain-id 99901
///   (same env) forge script script/DeployV3.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --unlocked \
///     --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
/// Broadcasting to mainnet additionally needs MOPSY_V3_DEPLOY_APPROVED=99901 and these values copied from the reviewed
/// dry run: EXPECTED_DEPLOYER, EXPECTED_SOCIAL_VAULT, EXPECTED_HOOK, EXPECTED_FACTORY and EXPECTED_PLAN_HASH. The plan
/// hash binds every address, role, salt, code hash and the Safes' nonces, so any change since the review stops the
/// script before it sends anything. A local fork (anvil's account) needs none of that and can never reach mainnet.
contract DeployV3 is Script {
    /// The official MOPSY token, the V3 quote. Fixed: V3 is built for this token only.
    address constant MOPSY = 0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F;
    /// The live ProtocolFeeVault, shared with V2. Its treasury is immutable.
    address constant FEE_VAULT = 0x2c354090d175b35871d32545E629306D95240E7b;
    /// Social claims: at most 20% of what is owed per rolling 24 hours, or this floor if larger (owner, 2026-12-13).
    uint256 constant WINDOW_FLOOR = 5_000_000 ether;
    address constant ANVIL_0 = 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266;

    struct V3Plan {
        address deployer;
        address owner; // Owner Safe: owns the LP locker and the social vault
        address treasury; // Treasury Safe: fee vault treasury, V3 LP fee recipient, social guardian
        address lpCollector;
        address attester;
        address socialVault;
        address hook;
        address factory;
    }

    function run() external returns (FairLaunchHook hook, FairLaunchFactoryV3 factory) {
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        bool localFork = msg.sender == ANVIL_0 && msg.sender.balance >= 1000 ether;

        uint64 nonce = vm.getNonce(msg.sender);
        V3Plan memory p = V3Plan({
            deployer: msg.sender,
            owner: vm.envAddress("OWNER"),
            treasury: vm.envAddress("TREASURY"),
            lpCollector: vm.envAddress("LP_COLLECTOR"),
            attester: vm.envAddress("ATTESTER"),
            socialVault: vm.computeCreateAddress(msg.sender, nonce),
            hook: address(0),
            factory: vm.computeCreateAddress(msg.sender, nonce + 2)
        });
        bytes32 initHash = keccak256(
            abi.encodePacked(
                type(FairLaunchHook).creationCode, abi.encode(Elysium.POOL_MANAGER, p.factory, MOPSY, FEE_VAULT)
            )
        );
        bytes32 salt;
        (salt, p.hook) = Elysium.mineSalt(Elysium.CREATE2_DEPLOYER, initHash);

        _preDeploy(p);
        _logPlan(p, nonce, salt, initHash);

        if (live && !localFork) {
            require(
                keccak256(bytes(vm.envOr("MOPSY_V3_DEPLOY_APPROVED", string("")))) == keccak256("99901"),
                "needs MOPSY_V3_DEPLOY_APPROVED=99901"
            );
            require(vm.envAddress("EXPECTED_DEPLOYER") == p.deployer, "deployer differs from the reviewed plan");
            require(
                vm.envAddress("EXPECTED_SOCIAL_VAULT") == p.socialVault, "social vault differs from the reviewed plan"
            );
            require(vm.envAddress("EXPECTED_HOOK") == p.hook, "hook differs from the reviewed plan");
            require(vm.envAddress("EXPECTED_FACTORY") == p.factory, "factory differs from the reviewed plan");
        }

        vm.startBroadcast(msg.sender); // the planned deployer: every predicted address is from its nonce
        SocialFeeVaultV3 social =
            new SocialFeeVaultV3(IERC20(MOPSY), WINDOW_FLOOR, p.factory, p.hook, p.owner, p.attester, p.treasury);
        hook = new FairLaunchHook{salt: salt}(IPoolManager(Elysium.POOL_MANAGER), p.factory, MOPSY, FEE_VAULT);
        factory = new FairLaunchFactoryV3(
            p.owner,
            IPoolManager(Elysium.POOL_MANAGER),
            IPositionManager(Elysium.POSITION_MANAGER),
            IAllowanceTransfer(Elysium.PERMIT2),
            hook,
            social,
            p.lpCollector,
            p.treasury
        );
        vm.stopBroadcast();

        require(
            address(social) == p.socialVault && address(hook) == p.hook && address(factory) == p.factory,
            "address prediction failed"
        );
        postDeploy(hook, factory, p.owner, p.treasury, p.lpCollector, p.attester, true);
        console.log("locker         ", address(factory.locker()));
        console.log("vault          ", address(factory.vault()));
        console.log("bonding        ", address(factory.bonding()));
        console.log("post-deploy checks passed");

        bytes32 planHash = _planHash(factory, p, salt, initHash);
        console.log("plan hash      ");
        console.logBytes32(planHash);
        if (live && !localFork) {
            require(vm.envBytes32("EXPECTED_PLAN_HASH") == planHash, "plan hash differs from the reviewed plan");
        }
        _record(live, factory, p, salt, initHash, planHash);
    }

    // ───────────────────────── checks ─────────────────────────

    function _preDeploy(V3Plan memory p) internal view {
        require(block.chainid == Elysium.CHAIN_ID, "chain: not Elysium mainnet (99901)");
        require(Elysium.POOL_MANAGER.codehash == DeployChecks.POOL_MANAGER_CODEHASH, "dependency: PoolManager");
        require(
            Elysium.POSITION_MANAGER.codehash == DeployChecks.POSITION_MANAGER_CODEHASH, "dependency: PositionManager"
        );
        require(Elysium.PERMIT2.codehash == DeployChecks.PERMIT2_CODEHASH, "dependency: Permit2");
        require(Elysium.CREATE2_DEPLOYER.codehash == DeployChecks.CREATE2_DEPLOYER_CODEHASH, "dependency: CREATE2");

        // The quote: the official MOPSY token, this build's LaunchToken, with no reward hook (transfers make no call).
        require(
            DeployChecks.matchesArtifact(MOPSY, "LaunchToken"), "quote: MOPSY differs from this build's LaunchToken"
        );
        require(address(LaunchToken(MOPSY).rewardToken()) == address(0), "quote: MOPSY has a reward token");
        require(keccak256(bytes(IERC20Metadata(MOPSY).symbol())) == keccak256("MOPSY"), "quote: symbol");
        require(IERC20Metadata(MOPSY).decimals() == 18, "quote: decimals");
        require(IERC20(MOPSY).totalSupply() == 1_000_000_000 ether, "quote: supply");

        // The shared fee vault: this build, and its immutable treasury is TREASURY.
        require(DeployChecks.matchesArtifact(FEE_VAULT, "ProtocolFeeVault"), "fee vault: differs from this build");
        require(ProtocolFeeVault(FEE_VAULT).treasury() == p.treasury, "fee vault: treasury is not TREASURY");

        // Parties: two different strict Safes (canonical 1.4.1, threshold >= 2, no module or guard, deployer not a
        // signer) with no signer in common. Two hot keys: the LP collector and the attester.
        address[] memory os = DeployChecks._checkSafe(p.owner, "owner", p.deployer);
        address[] memory ts = DeployChecks._checkSafe(p.treasury, "treasury", p.deployer);
        require(p.owner != p.treasury, "treasury: must differ from the owner");
        for (uint256 i; i < os.length; ++i) {
            for (uint256 j; j < ts.length; ++j) {
                require(os[i] != ts[j], "treasury: shares a signer with the owner Safe");
            }
        }
        address[2] memory hot = [p.lpCollector, p.attester];
        for (uint256 i; i < 2; ++i) {
            require(hot[i] != address(0) && !DeployChecks._isInfrastructure(hot[i]), "roles: zero or infrastructure");
            require(
                hot[i] != p.deployer && hot[i] != p.owner && hot[i] != p.treasury,
                "roles: LP_COLLECTOR and ATTESTER must differ from the deployer and the Safes"
            );
            require(
                hot[i] != p.hook && hot[i] != p.factory && hot[i] != p.socialVault && hot[i] != FEE_VAULT,
                "roles: a MOPSY contract"
            );
        }
        require(p.lpCollector != p.attester, "roles: LP_COLLECTOR and ATTESTER must differ");

        require(p.socialVault.code.length == 0, "plan: predicted social vault has code");
        require(p.hook.code.length == 0, "plan: predicted hook has code");
        require(p.factory.code.length == 0, "plan: predicted factory has code");
        require(uint160(p.hook) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "plan: hook address flags wrong");
        require(p.deployer.balance >= 0.05 ether, "deployer: balance below 0.05 HYPE");
    }

    /// Wiring, ownership, roles and bytecode of a V3 deployment. `fresh` also requires no launches and the planned
    /// roles (later rotations by the Owner Safe are allowed otherwise).
    function postDeploy(
        FairLaunchHook hook,
        FairLaunchFactoryV3 factory,
        address owner,
        address treasury,
        address lpCollector,
        address attester,
        bool fresh
    ) public view {
        ProtocolLPLocker locker = factory.locker();
        VestingVault vault = factory.vault();
        SocialFeeVaultV3 social = factory.socialVault();
        BondingCurveV3 bonding = factory.bonding();

        require(DeployChecks.matchesArtifact(address(factory), "FairLaunchFactoryV3"), "bytecode: factory");
        require(DeployChecks.matchesArtifact(address(hook), "FairLaunchHook"), "bytecode: hook");
        require(DeployChecks.matchesArtifact(address(locker), "ProtocolLPLocker"), "bytecode: locker");
        require(DeployChecks.matchesArtifact(address(social), "SocialFeeVaultV3"), "bytecode: social vault");
        require(DeployChecks.matchesArtifact(address(vault), "VestingVault"), "bytecode: vault");
        require(DeployChecks.matchesArtifact(address(bonding), "BondingCurveV3"), "bytecode: bonding curve");

        require(uint160(address(hook)) & Hooks.ALL_HOOK_MASK == Elysium.HOOK_FLAGS, "hook: address flags");
        require(address(hook.poolManager()) == Elysium.POOL_MANAGER, "hook: poolManager");
        require(hook.factory() == address(factory), "hook: factory");
        require(hook.whype() == MOPSY, "hook: quote is not MOPSY");
        require(hook.protocolVault() == FEE_VAULT, "hook: protocol vault");
        require(hook.MAX_FEE_BPS() == 500 && hook.PROTOCOL_FEE_BPS() == 40, "hook: fee constants");
        require(address(factory.hook()) == address(hook), "factory: hook");
        require(factory.quoteAsset() == MOPSY, "factory: quote");
        require(address(factory.poolManager()) == Elysium.POOL_MANAGER, "factory: poolManager");
        require(address(factory.positionManager()) == Elysium.POSITION_MANAGER, "factory: positionManager");
        require(address(factory.permit2()) == Elysium.PERMIT2, "factory: permit2");
        require(factory.BONDING_START_MCAP() == 10_000_000 ether, "factory: bonding start");
        require(locker.factory() == address(factory), "locker: factory");
        require(vault.factory() == address(factory), "vault: factory");
        require(bonding.factory() == address(factory) && address(bonding.hook()) == address(hook), "bonding: wiring");
        require(bonding.quoteAsset() == MOPSY, "bonding: quote");
        require(
            IERC20(MOPSY).allowance(address(bonding), address(hook)) == type(uint256).max, "bonding: hook allowance"
        );
        require(social.factory() == address(factory) && social.hook() == address(hook), "social vault: wiring");
        require(address(social.quote()) == MOPSY, "social vault: quote");
        require(
            social.WINDOW() == 24 hours && social.WINDOW_BPS() == 2_000 && social.windowFloor() == WINDOW_FLOOR,
            "social vault: claim limit"
        );
        require(social.ATTESTER_DELAY() == 48 hours && social.MAX_AUTH_TTL() == 15 minutes, "social vault: delays");
        {
            (, string memory n, string memory v, uint256 c, address at,,) = social.eip712Domain();
            require(
                keccak256(bytes(n)) == keccak256("MOPSY Social Fees") && keccak256(bytes(v)) == keccak256("1")
                    && c == block.chainid && at == address(social),
                "social vault: EIP-712 domain"
            );
        }
        require(ProtocolFeeVault(FEE_VAULT).treasury() == treasury, "fee vault: treasury");

        require(locker.owner() == owner && locker.pendingOwner() == address(0), "owner: locker");
        require(social.owner() == owner && social.pendingOwner() == address(0), "owner: social vault");
        require(social.guardian() != address(0) && social.guardian() != owner, "social vault: guardian");
        if (fresh) {
            require(factory.launchCount() == 0 && vault.scheduleCount() == 0, "fresh: launches exist");
            require(bonding.totalReserves() == 0, "fresh: reserves exist");
            require(locker.collector() == lpCollector, "locker: collector is not LP_COLLECTOR");
            require(locker.feeRecipient() == treasury, "locker: V3 LP fees must go to the Treasury Safe");
            require(social.attester() == attester && social.pendingAttester() == address(0), "social vault: attester");
            require(social.guardian() == treasury, "social vault: guardian is not the Treasury Safe");
            require(!social.claimsPaused(), "social vault: paused at deployment");
        }
    }

    // ───────────────────────── plan ─────────────────────────

    function _logPlan(V3Plan memory p, uint64 nonce, bytes32 salt, bytes32 initHash) internal pure {
        console.log("deployer       ", p.deployer);
        console.log("deployer nonce ", nonce);
        console.log("owner (Safe)   ", p.owner);
        console.log("treasury (Safe)", p.treasury);
        console.log("fee vault      ", FEE_VAULT);
        console.log("quote (MOPSY)  ", MOPSY);
        console.log("social vault   ", p.socialVault);
        console.log("hook (CREATE2) ", p.hook);
        console.log("hook salt      ");
        console.logBytes32(salt);
        console.log("hook initcode  ");
        console.logBytes32(initHash);
        console.log("factory        ", p.factory);
        console.log("LP collector   ", p.lpCollector);
        console.log("attester       ", p.attester);
    }

    function _nonceOf(address safe) internal view returns (uint256) {
        (bool ok, bytes memory ret) = safe.staticcall(abi.encodeWithSignature("nonce()"));
        return ok && ret.length == 32 ? abi.decode(ret, (uint256)) : 0;
    }

    function _planHash(FairLaunchFactoryV3 factory, V3Plan memory p, bytes32 salt, bytes32 initHash)
        internal
        view
        returns (bytes32)
    {
        bytes32 parties = keccak256(
            abi.encode(
                block.chainid,
                p.deployer,
                p.owner,
                p.treasury,
                p.lpCollector,
                p.attester,
                MOPSY,
                FEE_VAULT,
                WINDOW_FLOOR,
                _nonceOf(p.owner),
                _nonceOf(p.treasury)
            )
        );
        bytes32 code = keccak256(
            abi.encode(
                p.socialVault,
                p.hook,
                salt,
                initHash,
                address(factory),
                address(factory.locker()),
                address(factory.vault()),
                address(factory.bonding()),
                p.socialVault.codehash,
                p.hook.codehash,
                address(factory).codehash,
                address(factory.locker()).codehash,
                address(factory.vault()).codehash,
                address(factory.bonding()).codehash,
                MOPSY.codehash,
                FEE_VAULT.codehash
            )
        );
        return keccak256(abi.encode(parties, code));
    }

    /// The plan this run checked, as JSON. Never proof of deployment (forge runs this before it sends anything).
    function _record(
        bool live,
        FairLaunchFactoryV3 factory,
        V3Plan memory p,
        bytes32 salt,
        bytes32 initHash,
        bytes32 planHash
    ) internal {
        string memory k = "v3";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "planBlock", block.number);
        vm.serializeBool(k, "broadcastRequested", live);
        vm.serializeAddress(k, "deployer", p.deployer);
        vm.serializeAddress(k, "owner", p.owner);
        vm.serializeAddress(k, "treasury", p.treasury);
        vm.serializeAddress(k, "quote", MOPSY);
        vm.serializeAddress(k, "protocolFeeVault", FEE_VAULT);
        vm.serializeAddress(k, "hook", p.hook);
        vm.serializeBytes32(k, "hookSalt", salt);
        vm.serializeBytes32(k, "hookInitCodeHash", initHash);
        vm.serializeAddress(k, "factory", address(factory));
        vm.serializeAddress(k, "locker", address(factory.locker()));
        vm.serializeAddress(k, "vault", address(factory.vault()));
        vm.serializeAddress(k, "bonding", address(factory.bonding()));
        vm.serializeAddress(k, "socialVault", p.socialVault);
        vm.serializeAddress(k, "lpCollector", p.lpCollector);
        vm.serializeAddress(k, "lpRecipient", p.treasury);
        vm.serializeAddress(k, "attester", p.attester);
        vm.serializeAddress(k, "guardian", p.treasury);
        vm.serializeUint(k, "socialWindowFloor", WINDOW_FLOOR);
        vm.serializeUint(k, "bondingStartMcap", factory.BONDING_START_MCAP());
        vm.serializeBytes32(k, "factoryCodehash", address(factory).codehash);
        vm.serializeBytes32(k, "hookCodehash", p.hook.codehash);
        vm.serializeBytes32(k, "bondingCodehash", address(factory.bonding()).codehash);
        vm.serializeBytes32(k, "socialVaultCodehash", p.socialVault.codehash);
        string memory out = vm.serializeBytes32(k, "planHash", planHash);
        string memory path = vm.envOr("DEPLOY_PLAN", string("deployments/99901-v3.plan.json"));
        vm.writeJson(out, path);
        console.log("wrote", path);
    }
}
