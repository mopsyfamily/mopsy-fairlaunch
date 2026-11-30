// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {Elysium} from "../src/Elysium.sol";
import {DeployChecks} from "../script/DeployChecks.sol";

contract Multisig {} // stands in for the owner Safe: any contract

/// The deployment gates in script/DeployChecks.sol: each passes on a correct plan and stops a bad one with its message.
contract DeployChecksForkTest is ForkBase {
    address deployer = makeAddr("deployer");
    address treasuryOps = makeAddr("treasury-ops");
    address safe;

    function setUp() public override {
        super.setUp();
        safe = address(new Multisig());
        vm.deal(deployer, 1 ether);
    }

    function _plan() internal view returns (DeployChecks.Plan memory p) {
        address predicted = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 1);
        bytes32 initHash =
            keccak256(abi.encodePacked(type(FairLaunchHook).creationCode, abi.encode(Elysium.POOL_MANAGER, predicted)));
        (, address hookAddr) = Elysium.mineSalt(Elysium.CREATE2_DEPLOYER, initHash);
        p = DeployChecks.Plan(deployer, safe, treasuryOps, false, 0.05 ether, hookAddr, predicted);
    }

    function pre(DeployChecks.Plan memory p) external view {
        DeployChecks.preDeploy(p);
    }

    function post(address owner_, bool fresh) external view {
        DeployChecks.postDeploy(hook, factory, owner_, fresh);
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
        this.pre(p); // treasury is optional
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

        // So does a Kinetiq token pointing at another beacon. (A beacon implementation upgrade is checked the same way
        // through IBeacon.implementation(); it can't be mocked here without breaking the tokens' own calls.)
        vm.store(
            Elysium.KHYPE,
            0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50,
            bytes32(uint256(uint160(makeAddr("other-beacon"))))
        );
        _expectPre(p, "quotes: Kinetiq beacon changed");
        vm.revertToState(snap);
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

    function test_post_catchesOwnershipStateAndBytecode() public {
        vm.expectRevert(bytes("owner: factory owner is not OWNER"));
        this.post(makeAddr("someone"), true);

        vm.prank(owner);
        factory.transferOwnership(makeAddr("next"));
        vm.expectRevert(bytes("owner: an ownership transfer is pending"));
        this.post(owner, true);
        vm.prank(makeAddr("next"));
        factory.acceptOwnership();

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

    function test_post_disabledQuoteIsCaught() public {
        vm.prank(owner);
        factory.setQuoteAsset(Elysium.KMHYPE, false);
        vm.expectRevert(bytes("quotes: a reviewed quote asset is not enabled"));
        this.post(owner, true);
    }
}
