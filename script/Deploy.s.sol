// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {ProtocolFeeVault} from "../src/ProtocolFeeVault.sol";
import {SocialFeeVault} from "../src/SocialFeeVault.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Elysium} from "../src/Elysium.sol";
import {DeployChecks} from "./DeployChecks.sol";

/// MOPSY v2 deployment for Elysium mainnet. Transactions from the deployer:
///   [nonce n:  a new ProtocolFeeVault, only when FEE_VAULT is not given (rehearsals); v2 on mainnet reuses the
///              deployed fee vault, whose treasury is immutable]
///   next:      the SocialFeeVault (bound to the predicted hook and factory)
///   next:      the hook, through the CREATE2 deployer with a mined salt (address flags = hook permissions)
///   next:      the factory, which creates the ProtocolLPLocker and the vesting vault in its constructor
/// See docs/DEPLOYMENT.md. Dry run (sends nothing; prints the plan):
///   OWNER, TREASURY, FEE_VAULT, LP_COLLECTOR, LP_RECIPIENT, ATTESTER set; forge script script/Deploy.s.sol \
///     --rpc-url elysium --sender <deployer>
/// Broadcasting additionally needs MOPSY_DEPLOY_APPROVED=99901 and the EXPECTED_* addresses copied from the reviewed
/// dry run (EXPECTED_DEPLOYER, EXPECTED_HOOK, EXPECTED_FACTORY, EXPECTED_SOCIAL_VAULT, EXPECTED_FEE_VAULT): any
/// difference (another nonce, another build) stops it.
contract Deploy is Script {
    function run() external returns (FairLaunchHook hook, FairLaunchFactory factory) {
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);

        uint64 nonce = vm.getNonce(msg.sender);
        address reuse = vm.envOr("FEE_VAULT", address(0));
        bool reuseFeeVault = reuse != address(0);
        uint64 n0 = reuseFeeVault ? nonce : nonce + 1; // the social vault's nonce
        address feeVault = reuseFeeVault ? reuse : vm.computeCreateAddress(msg.sender, nonce);
        address socialVault = vm.computeCreateAddress(msg.sender, n0);
        address predicted = vm.computeCreateAddress(msg.sender, n0 + 2); // after the social vault and the hook call
        address treasury = vm.envAddress("TREASURY");
        bytes32 initHash = keccak256(
            abi.encodePacked(
                type(FairLaunchHook).creationCode, abi.encode(Elysium.POOL_MANAGER, predicted, Elysium.WHYPE, feeVault)
            )
        );
        (bytes32 salt, address hookAddr) = Elysium.mineSalt(Elysium.CREATE2_DEPLOYER, initHash);

        DeployChecks.Plan memory plan = DeployChecks.Plan({
            deployer: msg.sender,
            owner: vm.envAddress("OWNER"),
            treasury: treasury,
            allowEoaOwner: vm.envOr("ALLOW_EOA_OWNER", false),
            allowNonSafeOwner: vm.envOr("ALLOW_NON_SAFE_OWNER", false),
            allowNonSafeTreasury: vm.envOr("ALLOW_NON_SAFE_TREASURY", false),
            minDeployerBalance: vm.envOr("MIN_DEPLOYER_BALANCE", uint256(0.05 ether)),
            feeVault: feeVault,
            reuseFeeVault: reuseFeeVault,
            socialVault: socialVault,
            hook: hookAddr,
            factory: predicted,
            roles: DeployChecks.Roles({
                lpCollector: vm.envAddress("LP_COLLECTOR"),
                lpRecipient: vm.envAddress("LP_RECIPIENT"),
                attester: vm.envAddress("ATTESTER")
            })
        });
        DeployChecks.preDeploy(plan);

        console.log("chain          ", block.chainid);
        console.log("block          ", block.number);
        console.log("deployer       ", msg.sender);
        console.log("deployer nonce ", nonce);
        console.log("deployer bal   ", msg.sender.balance);
        console.log("owner          ", plan.owner);
        console.log("treasury       ", plan.treasury);
        console.log(reuseFeeVault ? "fee vault (reused)" : "fee vault (new)", feeVault);
        console.log("social vault   ", socialVault);
        console.log("hook (CREATE2) ", hookAddr);
        console.log("hook salt      ");
        console.logBytes32(salt);
        console.log("hook initcode  ");
        console.logBytes32(initHash);
        console.log("factory        ", predicted);
        console.log("LP collector   ", plan.roles.lpCollector);
        console.log("LP recipient   ", plan.roles.lpRecipient);
        console.log("attester       ", plan.roles.attester);

        if (live) {
            require(
                keccak256(bytes(vm.envOr("MOPSY_DEPLOY_APPROVED", string("")))) == keccak256("99901"),
                "needs MOPSY_DEPLOY_APPROVED=99901"
            );
            require(vm.envAddress("EXPECTED_DEPLOYER") == msg.sender, "deployer differs from the reviewed plan");
            require(vm.envAddress("EXPECTED_HOOK") == hookAddr, "hook address differs from the reviewed plan");
            require(vm.envAddress("EXPECTED_FACTORY") == predicted, "factory address differs from the reviewed plan");
            require(vm.envAddress("EXPECTED_FEE_VAULT") == feeVault, "fee vault address differs from the reviewed plan");
            require(
                vm.envAddress("EXPECTED_SOCIAL_VAULT") == socialVault,
                "social vault address differs from the reviewed plan"
            );
        }

        vm.startBroadcast();
        if (!reuseFeeVault) {
            require(address(new ProtocolFeeVault(IERC20(Elysium.WHYPE), treasury)) == feeVault, "fee vault prediction");
        }
        SocialFeeVault social =
            new SocialFeeVault(IERC20(Elysium.WHYPE), predicted, hookAddr, plan.owner, plan.roles.attester);
        hook = new FairLaunchHook{salt: salt}(IPoolManager(Elysium.POOL_MANAGER), predicted, Elysium.WHYPE, feeVault);
        factory = new FairLaunchFactory(
            plan.owner,
            IPoolManager(Elysium.POOL_MANAGER),
            IPositionManager(Elysium.POSITION_MANAGER),
            IAllowanceTransfer(Elysium.PERMIT2),
            hook,
            DeployChecks.v1QuoteAssets(),
            social,
            plan.roles.lpCollector,
            plan.roles.lpRecipient
        );
        vm.stopBroadcast();

        require(
            address(social) == socialVault && address(hook) == hookAddr && address(factory) == predicted,
            "address prediction failed"
        );
        DeployChecks.postDeploy(hook, factory, plan.owner, treasury, plan.roles, true);
        console.log("locker         ", address(factory.locker()));
        console.log("vault          ", address(factory.vault()));
        console.log("post-deploy checks passed");

        _record(live, hook, factory, plan, salt, initHash);
    }

    /// The plan this run checked, as JSON. Forge executes this body before it sends anything, so this is never proof
    /// of deployment: script/Verify.s.sol writes deployments/99901.json after checking the live chain.
    function _record(
        bool live,
        FairLaunchHook hook,
        FairLaunchFactory factory,
        DeployChecks.Plan memory plan,
        bytes32 salt,
        bytes32 initHash
    ) internal {
        string memory k = "deployment";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "planBlock", block.number);
        vm.serializeBool(k, "broadcastRequested", live);
        vm.serializeAddress(k, "deployer", plan.deployer);
        vm.serializeAddress(k, "owner", plan.owner);
        vm.serializeAddress(k, "treasury", plan.treasury);
        vm.serializeAddress(k, "protocolFeeVault", plan.feeVault);
        vm.serializeAddress(k, "hook", address(hook));
        vm.serializeBytes32(k, "hookSalt", salt);
        vm.serializeBytes32(k, "hookInitCodeHash", initHash);
        vm.serializeAddress(k, "factory", address(factory));
        vm.serializeAddress(k, "locker", address(factory.locker()));
        vm.serializeAddress(k, "vault", address(factory.vault()));
        vm.serializeAddress(k, "socialVault", address(factory.socialVault()));
        vm.serializeAddress(k, "lpCollector", plan.roles.lpCollector);
        vm.serializeAddress(k, "lpRecipient", plan.roles.lpRecipient);
        vm.serializeAddress(k, "attester", plan.roles.attester);
        vm.serializeBytes32(k, "factoryCodehash", address(factory).codehash);
        vm.serializeBytes32(k, "hookCodehash", address(hook).codehash);
        vm.serializeAddress(k, "quoteUpgradeAuthority", DeployChecks.QUOTE_UPGRADE_AUTHORITY);
        string memory out = vm.serializeAddress(k, "quoteAssets", DeployChecks.v1QuoteAssets());
        string memory path = vm.envOr("DEPLOY_PLAN", string("deployments/99901.plan.json"));
        vm.writeJson(out, path);
        console.log("wrote", path);
    }
}
