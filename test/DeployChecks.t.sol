// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {Elysium} from "../src/Elysium.sol";
import {DeployChecks} from "../script/DeployChecks.sol";

contract Multisig {} // some contract that is not a Safe

contract FakeSafe {
    // answers like a Safe but is not one (slot 0 is not a Safe singleton)
    function getThreshold() external pure returns (uint256) {
        return 3;
    }

    function getOwners() external pure returns (address[] memory) {
        return new address[](0);
    }
}

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address);
}

interface ISafeSetup {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;
}

/// The deployment gates in script/DeployChecks.sol: each passes on a correct plan and stops a bad one with its message.
contract DeployChecksForkTest is ForkBase {
    address deployer = makeAddr("deployer");
    address treasuryOps; // the planned treasury Safe
    address safe;
    address lpSafe; // the planned LP_RECIPIENT Safe

    function setUp() public override {
        super.setUp();
        // ForkBase enables every known quote asset (the contracts support any); mirror a V1 deployment: WHYPE only.
        vm.startPrank(owner);
        factory.setQuoteAsset(Elysium.KHYPE, false);
        factory.setQuoteAsset(Elysium.VKHYPE, false);
        factory.setQuoteAsset(Elysium.KMHYPE, false);
        vm.stopPrank();
        safe = _newSafe(_signers(makeAddr("signer-1"), makeAddr("signer-2"), makeAddr("signer-3")), 2);
        treasuryOps = _newSafe(_signers(makeAddr("t-signer-1"), makeAddr("t-signer-2"), makeAddr("t-signer-3")), 2);
        lpSafe = _newSafe(_signers(makeAddr("l-signer-1"), makeAddr("l-signer-2"), makeAddr("l-signer-3")), 2);
        vm.deal(deployer, 1 ether);
        minedHook = _mineHook();
        _setRoles();
    }

    /// A real Safe, created on the fork through the canonical Safe 1.4.1 proxy factory deployed on Elysium.
    function _newSafe(address[] memory signers, uint256 threshold) internal returns (address) {
        bytes memory init = abi.encodeCall(
            ISafeSetup.setup,
            (signers, threshold, address(0), "", DeployChecks.SAFE_FALLBACK_1_4_1, address(0), 0, payable(address(0)))
        );
        return ISafeProxyFactory(0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67)
            .createProxyWithNonce(DeployChecks.SAFE_L2_1_4_1, init, uint256(keccak256(abi.encode(signers, threshold))));
    }

    function _signers(address a, address b, address c) internal pure returns (address[] memory s) {
        s = new address[](3);
        (s[0], s[1], s[2]) = (a, b, c);
    }

    address minedHook; // salt mining is slow: mined once in setUp, reused by every _plan()

    function _plan() internal view returns (DeployChecks.Plan memory p) {
        // fresh: fee vault (n), social vault (n + 1), hook via CREATE2 (n + 2), factory (n + 3)
        uint64 n = vm.getNonce(deployer);
        p = DeployChecks.Plan(
            deployer,
            safe,
            treasuryOps,
            false,
            false,
            false,
            0.05 ether,
            vm.computeCreateAddress(deployer, n),
            false,
            vm.computeCreateAddress(deployer, n + 1),
            minedHook,
            vm.computeCreateAddress(deployer, n + 3),
            DeployChecks.Roles(lpCollector, lpSafe, attester, treasuryOps)
        );
    }

    function _mineHook() internal view returns (address hookAddr) {
        address predicted = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 3);
        bytes32 initHash = keccak256(
            abi.encodePacked(
                type(FairLaunchHook).creationCode,
                abi.encode(
                    Elysium.POOL_MANAGER,
                    predicted,
                    Elysium.WHYPE,
                    vm.computeCreateAddress(deployer, vm.getNonce(deployer))
                )
            )
        );
        (, hookAddr) = Elysium.mineSalt(Elysium.CREATE2_DEPLOYER, initHash);
    }

    function pre(DeployChecks.Plan memory p) external view {
        DeployChecks.preDeploy(p);
    }

    function post(address owner_, bool fresh) external view {
        DeployChecks.postDeploy(hook, factory, owner_, treasury, _roles, fresh);
    }

    function postWithTreasury(address treasury_) external view {
        DeployChecks.postDeploy(hook, factory, owner, treasury_, _roles, true);
    }

    DeployChecks.Roles _roles;

    function _setRoles() internal {
        _roles = DeployChecks.Roles(lpCollector, lpRecipient, attester, guardian);
    }

    function _expectPre(DeployChecks.Plan memory p, string memory why) internal {
        vm.expectRevert(bytes(why));
        this.pre(p);
    }

    function test_pre_passesOnAReviewedPlan() public view {
        this.pre(_plan());
    }

    function test_pre_ownerAndTreasurySeparation() public {
        DeployChecks.Plan memory p = _plan();
        p.owner = deployer;
        _expectPre(p, "owner: must differ from the deployer");
        p = _plan();
        p.owner = makeAddr("eoa");
        _expectPre(p, "owner: not a contract (use a multisig, or ALLOW_EOA_OWNER)");
        p.allowEoaOwner = true;
        this.pre(p); // explicit rehearsal opt-in
        p = _plan();
        p.owner = Elysium.POOL_MANAGER;
        _expectPre(p, "owner: is a protocol or Uniswap contract");
        p = _plan();
        p.treasury = safe;
        _expectPre(p, "treasury: must differ from the owner");
        p = _plan();
        p.treasury = deployer;
        _expectPre(p, "treasury: must differ from the deployer");
        p = _plan();
        p.treasury = address(0);
        _expectPre(p, "treasury: zero address"); // required: it receives every protocol fee, immutably
        p = _plan();
        p.treasury = p.hook;
        _expectPre(p, "treasury: is the hook, the factory or the fee vault");
        p = _plan();
        p.treasury = Elysium.WHYPE;
        _expectPre(p, "treasury: is a protocol or Uniswap contract");
    }

    /// The treasury is fixed forever in the hook, so it must be a proper Safe unless a rehearsal says otherwise.
    function test_pre_treasuryMustBeAProperSafe() public {
        DeployChecks.Plan memory p = _plan();
        p.treasury = makeAddr("eoa-treasury");
        _expectPre(p, "treasury: not a contract (use a Safe, or ALLOW_NON_SAFE_TREASURY)");
        p.treasury = address(new Multisig());
        _expectPre(p, "treasury: not a canonical Safe 1.4.1 proxy");
        p.treasury = address(new FakeSafe());
        _expectPre(p, "treasury: not a canonical Safe 1.4.1 proxy");
        p.treasury = _newSafe(_signers(makeAddr("x"), makeAddr("y"), makeAddr("z")), 1);
        _expectPre(p, "treasury: Safe threshold below 2");
        p.treasury = _newSafe(_signers(makeAddr("x"), deployer, makeAddr("z")), 2);
        _expectPre(p, "treasury: the deployer is a Safe signer");
        p.treasury = makeAddr("eoa-treasury");
        p.allowNonSafeTreasury = true;
        this.pre(p); // rehearsal only, explicitly
    }

    function test_pre_ownerMustBeAProperSafe() public {
        DeployChecks.Plan memory p = _plan();
        p.owner = _newSafe(_signers(makeAddr("a"), makeAddr("b"), makeAddr("c")), 1);
        _expectPre(p, "owner: Safe threshold below 2");
        p = _plan();
        p.owner = _newSafe(_signers(makeAddr("a"), deployer, makeAddr("c")), 2);
        _expectPre(p, "owner: the deployer is a Safe signer");
        p = _plan();
        p.owner = _newSafe(_signers(makeAddr("a"), makeAddr("b"), treasuryOps), 2);
        _expectPre(p, "owner: the treasury is a Safe signer");
        p = _plan();
        p.owner = address(new FakeSafe());
        _expectPre(p, "owner: not a canonical Safe 1.4.1 proxy");
        p = _plan();
        p.owner = address(new Multisig());
        _expectPre(p, "owner: not a canonical Safe 1.4.1 proxy");
        p.allowNonSafeOwner = true;
        this.pre(p); // another multisig, explicitly
    }

    /// A real Safe proxy is not enough: the singleton, threshold margin, modules, guard and fallback handler must all
    /// be the canonical, signature-only setup (review findings S2-01, R2-1).
    function test_pre_roleSafesAreStrict() public {
        DeployChecks.Plan memory p = _plan();
        // A canonical proxy on another singleton.
        p.owner = _newSafeOn(DeployChecks.SAFE_FALLBACK_1_4_1, 0x41675C099F32341bf84BFc5382aF534df5C7461a, "o1");
        _expectPre(p, "owner: Safe singleton is not SafeL2 1.4.1");
        // 2 of 2: losing one signer would lock it.
        p = _plan();
        address[] memory two = new address[](2);
        (two[0], two[1]) = (makeAddr("p"), makeAddr("q"));
        p.owner = _newSafe(two, 2);
        _expectPre(p, "owner: losing one signer would lock the Safe");
        // A module can act without signatures (and without moving the nonce).
        p = _plan();
        p.treasury = _newSafe(_signers(makeAddr("m1"), makeAddr("m2"), makeAddr("m3")), 2);
        p.roles.guardian = p.treasury;
        address module = makeAddr("module");
        vm.store(p.treasury, keccak256(abi.encode(address(1), uint256(1))), bytes32(uint256(uint160(module))));
        vm.store(p.treasury, keccak256(abi.encode(module, uint256(1))), bytes32(uint256(1)));
        _expectPre(p, "treasury: Safe has a module");
        // A guard.
        p = _plan();
        p.roles.lpRecipient = _newSafe(_signers(makeAddr("g1"), makeAddr("g2"), makeAddr("g3")), 2);
        vm.store(
            p.roles.lpRecipient,
            0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8,
            bytes32(uint256(uint160(makeAddr("guard"))))
        );
        _expectPre(p, "LP_RECIPIENT: Safe has a guard");
        // No (or another) fallback handler.
        p = _plan();
        p.roles.lpRecipient = _newSafeOn(address(0), DeployChecks.SAFE_L2_1_4_1, "l1");
        _expectPre(p, "LP_RECIPIENT: Safe fallback handler is not canonical 1.4.1");
        // LP_RECIPIENT must be a Safe at all.
        p = _plan();
        p.roles.lpRecipient = makeAddr("eoa-recipient");
        _expectPre(p, "LP_RECIPIENT: not a canonical Safe 1.4.1 proxy");
    }

    function _newSafeOn(address fallbackHandler, address singleton, string memory tag) internal returns (address) {
        address[] memory s3 = _signers(
            makeAddr(string.concat(tag, "-1")), makeAddr(string.concat(tag, "-2")), makeAddr(string.concat(tag, "-3"))
        );
        bytes memory init = abi.encodeCall(
            ISafeSetup.setup, (s3, 2, address(0), "", fallbackHandler, address(0), 0, payable(address(0)))
        );
        return ISafeProxyFactory(0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67).createProxyWithNonce(singleton, init, 7);
    }

    function test_pre_chainDependenciesAndQuotes() public {
        DeployChecks.Plan memory p = _plan();
        vm.chainId(1);
        _expectPre(p, "chain: not Elysium mainnet (99901)");
        vm.chainId(Elysium.CHAIN_ID);

        uint256 snap = vm.snapshotState();
        vm.etch(Elysium.PERMIT2, hex"00");
        _expectPre(p, "dependency: Permit2 code changed");
        vm.revertToState(snap);

        // A WHYPE upgrade since review (EIP-1967 implementation slot) stops the deployment.
        vm.store(
            Elysium.WHYPE,
            0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc,
            bytes32(uint256(uint160(makeAddr("new-impl"))))
        );
        _expectPre(p, "quotes: WHYPE implementation upgraded");
        vm.revertToState(snap);

        // V1 deploys with WHYPE only, so a Kinetiq token changing its beacon no longer gates the deployment.
        vm.store(
            Elysium.KHYPE,
            0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50,
            bytes32(uint256(uint160(makeAddr("other-beacon"))))
        );
        this.pre(p);
        vm.revertToState(snap);
    }

    function test_v1QuoteAssetsAreWhypeOnly() public pure {
        address[] memory q = DeployChecks.v1QuoteAssets();
        assertEq(q.length, 1);
        assertEq(q[0], Elysium.WHYPE);
    }

    function test_pre_planAddressesAndFunds() public {
        DeployChecks.Plan memory p = _plan();
        p.minDeployerBalance = 2 ether;
        _expectPre(p, "deployer: balance below MIN_DEPLOYER_BALANCE");
        p = _plan();
        vm.etch(p.factory, hex"00");
        _expectPre(p, "plan: predicted factory address already has code");
        vm.etch(p.factory, "");
        p = _plan();
        p.hook = address(uint160(p.hook) ^ 1);
        _expectPre(p, "plan: hook address flags wrong");
    }

    function test_post_passesOnTheRealBuild() public view {
        this.post(owner, true);
    }

    function test_post_wrongTreasuryIsCaught() public {
        vm.expectRevert(bytes("fee vault: treasury is not TREASURY"));
        this.postWithTreasury(makeAddr("other-treasury"));
    }

    function test_post_catchesOwnershipStateAndBytecode() public {
        vm.expectRevert(bytes("owner: factory owner is not OWNER"));
        this.post(makeAddr("someone"), true);

        vm.prank(owner);
        factory.transferOwnership(makeAddr("next"));
        vm.expectRevert(bytes("owner: an ownership transfer is pending"));
        this.post(owner, true);
        vm.startPrank(owner);
        locker.transferOwnership(makeAddr("next"));
        social.transferOwnership(makeAddr("next"));
        vm.stopPrank();
        vm.startPrank(makeAddr("next"));
        factory.acceptOwnership();
        locker.acceptOwnership();
        social.acceptOwnership();
        vm.stopPrank();

        _launch(_params(Elysium.WHYPE));
        vm.expectRevert(bytes("owner: factory owner is not OWNER"));
        this.post(owner, false);
        vm.expectRevert(bytes("factory: launches exist"));
        this.post(makeAddr("next"), true);
        this.post(makeAddr("next"), false); // an existing deployment with launches verifies

        // One changed byte outside the immutable slots is caught.
        address l = address(factory.locker());
        bytes memory code = l.code;
        code[code.length - 60] = bytes1(uint8(code[code.length - 60]) ^ 0xff);
        vm.etch(l, code);
        vm.expectRevert(bytes("bytecode: locker differs from this build"));
        this.post(makeAddr("next"), false);
    }

    function test_post_disabledWhypeIsCaught() public {
        vm.prank(owner);
        factory.setQuoteAsset(Elysium.WHYPE, false);
        vm.expectRevert(bytes("quotes: WHYPE is not enabled"));
        this.post(owner, true);
    }

    /// A fresh V1 deployment enables WHYPE only; a market the owner adds later is fine on an existing deployment.
    function test_post_v1EnablesOnlyWhype() public {
        vm.startPrank(owner);
        factory.setQuoteAsset(Elysium.KHYPE, true);
        vm.stopPrank();
        vm.expectRevert(bytes("quotes: only WHYPE may be enabled at V1 deployment"));
        this.post(owner, true);
        this.post(owner, false); // later markets: the owner's call, after review
    }

    // ───────────────────────── v2 roles ─────────────────────────

    function test_pre_rolesMustBeSeparateParties() public {
        DeployChecks.Plan memory p = _plan();
        p.roles.lpCollector = address(0);
        _expectPre(p, "roles: LP_COLLECTOR is the zero address");
        p = _plan();
        p.roles.lpRecipient = Elysium.POOL_MANAGER;
        _expectPre(p, "roles: LP_RECIPIENT is a protocol or Uniswap contract");
        p = _plan();
        p.roles.attester = safe;
        _expectPre(p, "roles: ATTESTER must differ from the deployer, the owner and the treasury");
        p = _plan();
        p.roles.lpRecipient = treasuryOps;
        _expectPre(p, "roles: LP_RECIPIENT must differ from the deployer, the owner and the treasury");
        p = _plan();
        p.roles.lpCollector = deployer;
        _expectPre(p, "roles: LP_COLLECTOR must differ from the deployer, the owner and the treasury");
        p = _plan();
        p.roles.lpRecipient = p.socialVault;
        _expectPre(p, "roles: LP_RECIPIENT is a MOPSY contract");
        p = _plan();
        p.roles.attester = p.roles.lpCollector;
        _expectPre(p, "roles: LP_COLLECTOR, LP_RECIPIENT and ATTESTER must all differ");
    }

    /// The guardian (the Treasury Safe on mainnet) is a second party: never the owner, the deployer or another role.
    function test_pre_guardianIsASeparateSafe() public {
        DeployChecks.Plan memory p = _plan();
        p.roles.guardian = address(0);
        _expectPre(p, "roles: GUARDIAN is the zero address");
        p = _plan();
        p.roles.guardian = safe;
        _expectPre(p, "roles: GUARDIAN must differ from the owner and the deployer");
        p = _plan();
        p.roles.guardian = deployer;
        _expectPre(p, "roles: GUARDIAN must differ from the owner and the deployer");
        p = _plan();
        p.roles.guardian = p.roles.attester;
        _expectPre(p, "roles: GUARDIAN must differ from LP_COLLECTOR, LP_RECIPIENT and ATTESTER");
        p = _plan();
        p.roles.guardian = p.socialVault;
        _expectPre(p, "roles: GUARDIAN is a MOPSY contract");
        p = _plan();
        p.roles.guardian = makeAddr("eoa-guardian");
        _expectPre(p, "guardian: not a canonical Safe 1.4.1 proxy");
        // A separate Safe that shares a signer with the owner Safe is not a second party (S2-02).
        p = _plan();
        p.roles.guardian = _newSafe(_signers(makeAddr("x-1"), makeAddr("signer-2"), makeAddr("x-3")), 2);
        _expectPre(p, "guardian: shares a signer with the owner Safe");
    }

    function test_post_rolesMustMatchThePlan() public {
        _roles.lpRecipient = makeAddr("other-recipient");
        vm.expectRevert(bytes("locker: fee recipient is not LP_RECIPIENT"));
        this.post(owner, true);
        this.post(owner, false); // rotated later by the owner: fine on an existing deployment
        _setRoles();
        _roles.attester = makeAddr("other-attester");
        vm.expectRevert(bytes("social vault: attester is not ATTESTER"));
        this.post(owner, true);
        _setRoles();
        vm.prank(owner);
        social.pauseClaims();
        vm.expectRevert(bytes("social vault: claims paused at deployment"));
        this.post(owner, true);
        vm.prank(guardian);
        social.resumeClaims();
        _roles.guardian = makeAddr("other-guardian");
        vm.expectRevert(bytes("social vault: guardian is not GUARDIAN"));
        this.post(owner, true);
        _setRoles();
        vm.prank(owner);
        social.proposeAttester(makeAddr("next-attester"));
        vm.expectRevert(bytes("social vault: attester rotation pending at deployment"));
        this.post(owner, true);
    }

    function test_post_lockerAndSocialOwnershipChecked() public {
        vm.prank(owner);
        locker.transferOwnership(makeAddr("next"));
        vm.expectRevert(bytes("owner: a locker ownership transfer is pending"));
        this.post(owner, true);
        vm.prank(makeAddr("next"));
        locker.acceptOwnership();
        vm.expectRevert(bytes("owner: locker owner is not OWNER"));
        this.post(owner, true);
    }
}
