// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {DeployV3} from "../../script/DeployV3.s.sol";
import {FairLaunchFactoryV3} from "../../src/FairLaunchFactoryV3.sol";
import {FairLaunchHook} from "../../src/FairLaunchHook.sol";
import {BondingCurveV3} from "../../src/BondingCurveV3.sol";

/// Deployment rehearsal: runs script/DeployV3.s.sol itself on an Elysium mainnet fork with the real Owner Safe,
/// Treasury Safe, fee vault and MOPSY token (all its pre- and post-deploy checks), then launches through the result.
contract DeployV3ForkTest is Test {
    address constant MOPSY = 0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F;
    address constant OWNER_SAFE = 0x13734839c1EBbBe483cF725328517C3613260218;
    address constant TREASURY_SAFE = 0xe6F196fB4f618eB9F951c9E60Edf8662c2Ead843;

    function test_rehearsal_deployChecksAndLaunch() public {
        vm.createSelectFork("elysium", 23_900_000);
        vm.setEnv("OWNER", vm.toString(OWNER_SAFE));
        vm.setEnv("TREASURY", vm.toString(TREASURY_SAFE));
        vm.setEnv("LP_COLLECTOR", vm.toString(0x31c238f2498F210d7b7f5D98172c8E6632839f4b));
        vm.setEnv("ATTESTER", vm.toString(0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E));
        vm.setEnv("DEPLOY_PLAN", "deployments/99901-v3.test.plan.json");
        DeployV3 d = new DeployV3();
        vm.deal(address(this), 1 ether); // this test is the deployer
        (FairLaunchHook hook, FairLaunchFactoryV3 factory) = d.run();

        // The script's own checks passed; repeat them as an independent read of the result.
        d.postDeploy(
            hook,
            factory,
            OWNER_SAFE,
            TREASURY_SAFE,
            0x31c238f2498F210d7b7f5D98172c8E6632839f4b,
            0x7A1D27B222e43b71651BC4AfA85165AcD7FB126E,
            true
        );

        // Smoke: a Direct launch with a creator buy, and a Bonding launch with a curve buy, all in MOPSY.
        address creator = makeAddr("creator");
        deal(MOPSY, creator, 2_000_000 ether);
        FairLaunchFactoryV3.LaunchParams memory p;
        p.name = "Rehearsal";
        p.symbol = "RHR";
        p.totalSupply = 1_000_000_000 ether;
        p.quote = MOPSY;
        p.startTick = -46_000;
        p.buyFeeBps = 100;
        p.sellFeeBps = 200;
        p.feeRecipient = creator;
        p.buyAmount = 1_000_000 ether;
        vm.startPrank(creator);
        IERC20(MOPSY).approve(address(factory), type(uint256).max);
        (,, uint256 bought) = factory.launch(p);
        p.startTick = 0;
        p.buyAmount = 0;
        (, address bt,) = factory.launchBonding(p);
        BondingCurveV3 curve = factory.bonding();
        IERC20(MOPSY).approve(address(curve), 1_000_000 ether);
        uint256 out = curve.buy(bt, 1_000_000 ether, 1, block.timestamp);
        vm.stopPrank();
        assertGt(bought, 0);
        assertGt(out, 0);
        assertEq(factory.launchCount(), 2);
    }
}
