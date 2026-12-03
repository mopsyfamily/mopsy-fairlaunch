// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPositionManager} from "@uniswap/v4-periphery/src/interfaces/IPositionManager.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {LaunchToken} from "./LaunchToken.sol";
import {FairLaunchHook} from "./FairLaunchHook.sol";
import {PermanentLPLocker} from "./PermanentLPLocker.sol";
import {VestingVault} from "./VestingVault.sol";

/// @title FairLaunchFactory (MOPSY, mopsy.family)
/// @notice One transaction launches a token straight into Uniswap v4 (no bonding curve): deploy a fixed-supply
/// token, register fees with the hook, initialize the pool, mint one single-sided LP position owned by the
/// permanent locker, and place any creator/treasury allocations in the vesting vault. Any failure reverts the
/// whole launch, so there is no partially launched state to recover.
/// The owner can only curate the quote-asset list for future launches. It has no power over launched tokens,
/// pools, positions, fees or schedules.
contract FairLaunchFactory is Ownable2Step, ReentrancyGuard {
    using PoolIdLibrary for PoolKey;

    uint16 public constant BPS = 10_000;
    uint16 public constant MIN_LIQUIDITY_BPS = 5_000;
    uint24 public constant LP_FEE = 10_000; // 1%, paid to locked LP, collected to the launch's fee recipient
    int24 public constant TICK_SPACING = 200;
    uint256 public constant MAX_ALLOCATIONS = 8;
    uint256 public constant MIN_SUPPLY = 1e18;
    uint256 public constant MAX_SUPPLY = 1e33; // keeps LaunchToken reward math far from overflow
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    IPoolManager public immutable poolManager;
    IPositionManager public immutable positionManager;
    IAllowanceTransfer public immutable permit2;
    FairLaunchHook public immutable hook;
    PermanentLPLocker public immutable locker;
    VestingVault public immutable vault;

    struct Allocation {
        address beneficiary;
        uint16 bps;
        uint32 cliff; // seconds after launch before anything vests
        uint32 vesting; // linear vesting seconds after the cliff; 0 = plain lock until the cliff
    }

    struct LaunchParams {
        string name;
        string symbol;
        uint256 totalSupply;
        address quote;
        /// Starting price as a tick of (quote per launch token), any token ordering. Multiple of TICK_SPACING.
        int24 startTick;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        /// Share of the creator side of each trading fee (after the 0.4% protocol part) streamed to holders; 0 = off.
        uint16 rewardBps;
        address feeRecipient;
        /// Optional second recipient of the creator side; shareBps of it, side by side with rewardBps (sum <= 100%).
        address shareRecipient;
        uint16 shareBps;
        Allocation[] allocations; // empty = Pure Fair (100% liquidity)
    }

    struct Launch {
        address token;
        address creator;
        address quote;
        PoolId poolId;
        uint256 positionId;
        uint128 liquidity;
        uint256 liquidityTokens; // tokens actually deposited in the LP
        uint256 burnedDust; // rounding remainder of the LP share, sent to DEAD
        uint16 liquidityBps;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        uint16 rewardBps;
        uint16 shareBps;
        address feeRecipient;
        address shareRecipient;
        uint64 launchedAt;
        bool pureFair;
    }

    mapping(address => bool) public isQuoteAsset;
    Launch[] private _launches;
    mapping(address => uint256) public launchIdOf; // token => id + 1

    event QuoteAssetSet(address indexed asset, bool allowed);
    event Launched(
        uint256 indexed id,
        address indexed token,
        address indexed creator,
        address quote,
        PoolId poolId,
        uint256 positionId,
        uint256 totalSupply,
        uint256 liquidityTokens,
        int24 startTick,
        bool pureFair
    );
    event AllocationCreated(
        uint256 indexed launchId,
        uint256 indexed scheduleId,
        address indexed beneficiary,
        uint256 amount,
        uint64 cliff,
        uint64 end
    );

    error QuoteNotAllowed();
    error BadSupply();
    error BadAllocations();
    error BadTick();
    error ZeroAddress();
    error HookMismatch();
    error LockFailed();
    error BadRecipient();
    error BadShares();

    constructor(
        address owner_,
        IPoolManager poolManager_,
        IPositionManager positionManager_,
        IAllowanceTransfer permit2_,
        FairLaunchHook hook_,
        address[] memory quoteAssets
    ) Ownable(owner_) {
        if (address(positionManager_.poolManager()) != address(poolManager_)) {
            revert HookMismatch();
        }
        if (hook_.factory() != address(this) || hook_.poolManager() != poolManager_) revert HookMismatch();
        poolManager = poolManager_;
        positionManager = positionManager_;
        permit2 = permit2_;
        hook = hook_;
        locker = new PermanentLPLocker(positionManager_);
        vault = new VestingVault();
        for (uint256 i; i < quoteAssets.length; ++i) {
            _setQuote(quoteAssets[i], true);
        }
    }

    // ───────────────────────── admin (future launches only) ─────────────────────────

    function setQuoteAsset(address asset, bool allowed) external onlyOwner {
        _setQuote(asset, allowed);
    }

    function _setQuote(address asset, bool allowed) private {
        if (asset.code.length == 0) revert ZeroAddress();
        isQuoteAsset[asset] = allowed;
        emit QuoteAssetSet(asset, allowed);
    }

    // ───────────────────────── launch ─────────────────────────

    function launch(LaunchParams calldata p) external nonReentrant returns (uint256 id, address token) {
        if (!isQuoteAsset[p.quote]) revert QuoteNotAllowed();
        if (p.totalSupply < MIN_SUPPLY || p.totalSupply > MAX_SUPPLY) revert BadSupply();
        if (p.feeRecipient == address(0)) revert ZeroAddress();
        if (_isInfrastructure(p.feeRecipient)) revert BadRecipient();
        if ((p.shareBps == 0) != (p.shareRecipient == address(0))) revert BadShares();
        if (p.shareRecipient != address(0) && _isInfrastructure(p.shareRecipient)) revert BadRecipient();
        if (uint256(p.rewardBps) + p.shareBps > BPS) revert BadShares();
        uint256 allocBps;
        uint256 n = p.allocations.length;
        if (n > MAX_ALLOCATIONS) revert BadAllocations();
        for (uint256 i; i < n; ++i) {
            Allocation calldata a = p.allocations[i];
            if (a.beneficiary == address(0) || a.bps == 0) revert BadAllocations();
            if (_isInfrastructure(a.beneficiary)) revert BadAllocations();
            if (uint256(a.cliff) + a.vesting == 0) revert BadAllocations(); // allocations must be locked or vested
            allocBps += a.bps;
        }
        if (allocBps > BPS - MIN_LIQUIDITY_BPS) revert BadAllocations();
        if (p.startTick % TICK_SPACING != 0) revert BadTick();

        id = _launches.length;
        token = _deployToken(p);
        bool tokenIs0 = token < p.quote;
        PoolKey memory key = PoolKey({
            currency0: Currency.wrap(tokenIs0 ? token : p.quote),
            currency1: Currency.wrap(tokenIs0 ? p.quote : token),
            fee: LP_FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });

        hook.register(
            key,
            FairLaunchHook.PoolConfig({
                launchToken: token,
                quote: Currency.wrap(p.quote),
                quoteIs0: !tokenIs0,
                buyFeeBps: p.buyFeeBps,
                sellFeeBps: p.sellFeeBps,
                rewardBps: p.rewardBps,
                shareBps: p.shareBps,
                feeRecipient: p.feeRecipient,
                shareRecipient: p.shareRecipient
            })
        );

        uint256 lpTokens = p.totalSupply - p.totalSupply * allocBps / BPS;
        (uint256 positionId, uint128 liquidity) =
            _seedLiquidity(key, token, tokenIs0, p.startTick, lpTokens, p.feeRecipient);
        uint256 used = p.totalSupply - IERC20(token).balanceOf(address(this));

        Launch storage l = _launches.push();
        l.token = token;
        l.creator = msg.sender;
        l.quote = p.quote;
        l.poolId = key.toId();
        l.positionId = positionId;
        l.liquidity = liquidity;
        l.liquidityTokens = used;
        l.liquidityBps = uint16(BPS - allocBps);
        l.buyFeeBps = p.buyFeeBps;
        l.sellFeeBps = p.sellFeeBps;
        l.rewardBps = p.rewardBps;
        l.feeRecipient = p.feeRecipient;
        l.shareRecipient = p.shareRecipient;
        l.shareBps = p.shareBps;
        l.launchedAt = uint64(block.timestamp);
        l.pureFair = n == 0;
        launchIdOf[token] = id + 1;

        _allocate(id, token, p.totalSupply, p.allocations);

        // LP rounding dust (a few wei) is burned so nothing stays with the factory.
        uint256 dust = IERC20(token).balanceOf(address(this));
        if (dust != 0) IERC20(token).transfer(DEAD, dust);
        l.burnedDust = dust;

        emit Launched(id, token, msg.sender, p.quote, l.poolId, positionId, p.totalSupply, used, p.startTick, n == 0);
    }

    /// Protocol and Uniswap contracts can never use tokens sent to them: they would be stranded, or (PoolManager)
    /// credited to whoever syncs and settles first, since vault release and LP fee collection are permissionless.
    function _isInfrastructure(address a) private view returns (bool) {
        return a == address(poolManager) || a == address(positionManager) || a == address(permit2) || a == address(hook)
            || a == address(locker) || a == address(vault) || a == address(this) || a == DEAD;
    }

    function _deployToken(LaunchParams calldata p) private returns (address) {
        address[] memory excluded = new address[](7);
        excluded[0] = address(poolManager);
        excluded[1] = address(positionManager);
        excluded[2] = address(this);
        excluded[3] = address(vault);
        excluded[4] = address(locker);
        excluded[5] = address(hook);
        excluded[6] = DEAD;
        return address(
            new LaunchToken(
                p.name,
                p.symbol,
                p.totalSupply,
                address(this),
                address(hook),
                p.rewardBps == 0 ? address(0) : p.quote,
                excluded
            )
        );
    }

    function _seedLiquidity(
        PoolKey memory key,
        address token,
        bool tokenIs0,
        int24 startTick,
        uint256 amount,
        address feeRecipient
    ) private returns (uint256 positionId, uint128 liquidity) {
        int24 maxUsable = TickMath.MAX_TICK / TICK_SPACING * TICK_SPACING;
        // Pool price is currency1 per currency0; invert when the launch token is currency1.
        int24 poolTick = tokenIs0 ? startTick : -startTick;
        if (poolTick <= -maxUsable || poolTick >= maxUsable) revert BadTick();
        // Single-sided: all launch token, range starts exactly at the opening price.
        (int24 lower, int24 upper) = tokenIs0 ? (poolTick, maxUsable) : (-maxUsable, poolTick);
        uint160 sqrtP = TickMath.getSqrtPriceAtTick(poolTick);
        uint160 sqrtA = TickMath.getSqrtPriceAtTick(lower);
        uint160 sqrtB = TickMath.getSqrtPriceAtTick(upper);
        liquidity = tokenIs0
            ? LiquidityAmounts.getLiquidityForAmount0(sqrtA, sqrtB, amount)
            : LiquidityAmounts.getLiquidityForAmount1(sqrtA, sqrtB, amount);

        poolManager.initialize(key, sqrtP);

        IERC20(token).approve(address(permit2), amount);
        permit2.approve(token, address(positionManager), uint160(amount), uint48(block.timestamp));

        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(
            key,
            lower,
            upper,
            uint256(liquidity),
            tokenIs0 ? amount : 0,
            tokenIs0 ? 0 : amount,
            address(locker),
            bytes("")
        );
        params[1] = abi.encode(key.currency0, key.currency1);
        positionId = positionManager.nextTokenId();
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), params),
            block.timestamp
        );

        locker.register(positionId, feeRecipient);
        if (positionManager.getPositionLiquidity(positionId) != liquidity) revert LockFailed();
    }

    function _allocate(uint256 launchId, address token, uint256 supply, Allocation[] calldata allocs) private {
        for (uint256 i; i < allocs.length; ++i) {
            Allocation calldata a = allocs[i];
            uint256 amount = supply * a.bps / BPS;
            uint64 cliff = uint64(block.timestamp) + a.cliff;
            uint64 end = cliff + a.vesting;
            IERC20(token).transfer(address(vault), amount);
            uint256 sid = vault.create(token, a.beneficiary, uint128(amount), cliff, end);
            emit AllocationCreated(launchId, sid, a.beneficiary, amount, cliff, end);
        }
    }

    // ───────────────────────── views ─────────────────────────

    function launchCount() external view returns (uint256) {
        return _launches.length;
    }

    function getLaunch(uint256 id) external view returns (Launch memory) {
        return _launches[id];
    }
}
