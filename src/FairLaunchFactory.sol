// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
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
import {ProtocolLPLocker} from "./ProtocolLPLocker.sol";
import {SocialFeeVault} from "./SocialFeeVault.sol";
import {VestingVault} from "./VestingVault.sol";
import {BondingCurve} from "./BondingCurve.sol";

interface IWETH {
    function deposit() external payable;
}

/// @title FairLaunchFactory (MOPSY, mopsy.family)
/// @notice One transaction launches a token straight into Uniswap v4 (no bonding curve): deploy a fixed-supply
/// token, register fees with the hook, initialize the pool, and put the whole supply in one single-sided LP position
/// owned by the permanent locker, whose LP fees belong to the protocol (MOPSY v2). Creators get no free tokens. They may buy at launch, in the same transaction, with
/// real HYPE sent as msg.value: the buy goes through the pool like any other (same curve, same fees), is capped at
/// MAX_INITIAL_BUY_BPS of supply, and may lock any share of what was bought in the vesting vault until a set time.
/// Any failure reverts the whole launch, so there is no partially launched state to recover.
/// The creator side of the trading fee may go to a wallet or, in MOPSY v2, to a GitHub or X account through the
/// SocialFeeVault (claimed later by that account's owner).
/// Dual Launch: `launchBonding` starts a token on the BondingCurve contract instead (fixed 1B supply, WHYPE, opening at
/// the owner-set reference start market cap). The curve's graduating buy calls back `graduateBonding`, which opens the
/// pool at the curve's last price with a full-range position, locked forever the same way.
/// The owner can only curate the quote-asset list and the bonding reference start market cap, both for future
/// launches. It has no power over launched tokens, pools, positions, curves, fees or schedules.
contract FairLaunchFactory is Ownable2Step, ReentrancyGuard, IUnlockCallback {
    using PoolIdLibrary for PoolKey;

    uint16 public constant BPS = 10_000;
    /// The creator's launch buy can take at most 10% of supply.
    uint16 public constant MAX_INITIAL_BUY_BPS = 1_000;
    uint32 public constant MIN_LOCK = 1 days;
    uint32 public constant MAX_LOCK = 4 * 365 days;
    uint24 public constant LP_FEE = 10_000; // 1%, paid to the locked LP position: protocol revenue (ProtocolLPLocker)
    uint8 public constant SHARE_WALLET = 0;
    uint8 public constant SHARE_GITHUB = 1;
    uint8 public constant SHARE_X = 2;
    int24 public constant TICK_SPACING = 200;
    uint256 public constant MIN_SUPPLY = 1e18;
    uint256 public constant MAX_SUPPLY = 1e33; // keeps LaunchToken reward math far from overflow
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    /// Bonding launches: the fixed supply, and bounds and maximum age of the reference start market cap (in WHYPE).
    uint256 public constant BONDING_SUPPLY = 1_000_000_000 ether;
    uint256 public constant MIN_REF_START_MCAP = 1e16;
    uint256 public constant MAX_REF_START_MCAP = 1e24;
    uint256 public constant REF_MAX_AGE = 7 days;
    /// Least time between two reference updates, so chained 2x steps can't move it far in one block.
    uint256 public constant REF_COOLDOWN = 24 hours;

    IPoolManager public immutable poolManager;
    IPositionManager public immutable positionManager;
    IAllowanceTransfer public immutable permit2;
    FairLaunchHook public immutable hook;
    ProtocolLPLocker public immutable locker;
    VestingVault public immutable vault;
    SocialFeeVault public immutable socialVault;
    BondingCurve public immutable bonding;

    struct LaunchParams {
        string name;
        string symbol;
        uint256 totalSupply;
        address quote;
        /// Starting price as a tick of (quote per launch token), any token ordering. Multiple of TICK_SPACING.
        int24 startTick;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        /// The creator side of each trading fee (after the 0.4% protocol part) goes to one or two of: holder rewards
        /// (rewardBps), the recipient wallet (shareRecipient, shareBps) and the creator wallet (feeRecipient, the
        /// remainder). Allowed: one at 100%, or two with any split. rewardBps and shareBps both non-zero must sum to
        /// 100%. feeRecipient is always set: it also receives refused holder parts (never LP fees).
        uint16 rewardBps;
        address feeRecipient;
        /// The recipient is a wallet (shareKind 0, shareRecipient set) or a GitHub (1) / X (2) account, identified by
        /// the provider's immutable numeric user id (shareSocialId), with shareRecipient left zero.
        address shareRecipient;
        uint16 shareBps;
        uint8 shareKind;
        uint64 shareSocialId;
        /// Creator's launch buy (msg.value of HYPE, 0 = none): share of the tokens bought to lock, for how long, and the
        /// least it must return (slippage).
        uint16 lockBps;
        uint32 lockDuration;
        uint256 minTokensOut;
    }

    struct Launch {
        address token;
        address creator;
        address quote;
        PoolId poolId;
        uint256 positionId;
        uint128 liquidity;
        uint256 liquidityTokens; // tokens actually deposited in the LP
        uint256 burnedDust; // LP-share tokens the mint left (rounding, plus any sent to the factory before), sent to DEAD
        uint16 liquidityBps;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        uint16 rewardBps;
        uint16 shareBps;
        address feeRecipient;
        address shareRecipient; // the SocialFeeVault for a social recipient
        uint8 shareKind; // SHARE_WALLET, SHARE_GITHUB or SHARE_X
        uint64 shareSocialId; // the provider's user id (social recipients only)
        uint64 launchedAt;
        bool pureFair; // always true: the whole supply goes to the pool
        uint256 initialBuyQuote; // HYPE the creator paid at launch (0 = no buy)
        uint256 initialBuyTokens; // tokens it bought
        uint256 lockedTokens; // of which locked in the vesting vault
        uint256 lockScheduleId; // vault schedule of the lock (meaningful only when lockedTokens > 0)
        uint64 lockUntil;
        bool bonding; // a bonding launch: positionId and the liquidity fields are set when it graduates
    }

    mapping(address => bool) public isQuoteAsset;
    /// The start market cap of every new bonding launch, in WHYPE wei, and when the owner last set it. The owner keeps
    /// it at $3,000 from a validated HYPE/USD price; bonding launches stop when it is older than REF_MAX_AGE.
    uint256 public refStartMcap;
    uint64 public refUpdatedAt;
    Launch[] private _launches;
    mapping(address => uint256) public launchIdOf; // token => id + 1

    event QuoteAssetSet(address indexed asset, bool allowed);
    event RefStartMcapSet(uint256 startMcap);
    event BondingGraduated(uint256 indexed id, uint256 positionId, uint128 liquidity, uint256 tokens, uint256 quote);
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
    event InitialBuy(
        uint256 indexed launchId,
        address indexed creator,
        uint256 quoteIn,
        uint256 tokensOut,
        uint256 locked,
        uint256 scheduleId,
        uint64 lockUntil
    );

    error QuoteNotAllowed();
    error BadSupply();
    error BadLock();
    error BuyTooLarge();
    error Slippage();
    error OnlyPoolManager();
    error BadTick();
    error ZeroAddress();
    error HookMismatch();
    error LockFailed();
    error BadRecipient();
    error BadShares();
    error BadRef();
    error StaleRef();
    error RefCooldown();
    error RefOutOfBounds();
    error OnlyBonding();
    error RenounceDisabled();

    constructor(
        address owner_,
        IPoolManager poolManager_,
        IPositionManager positionManager_,
        IAllowanceTransfer permit2_,
        FairLaunchHook hook_,
        address[] memory quoteAssets,
        SocialFeeVault socialVault_,
        address lpCollector_,
        address lpFeeRecipient_
    ) Ownable(owner_) {
        if (address(positionManager_.poolManager()) != address(poolManager_)) {
            revert HookMismatch();
        }
        if (hook_.factory() != address(this) || hook_.poolManager() != poolManager_) revert HookMismatch();
        if (
            socialVault_.factory() != address(this) || socialVault_.hook() != address(hook_)
                || address(socialVault_.whype()) != hook_.whype()
        ) revert HookMismatch();
        poolManager = poolManager_;
        positionManager = positionManager_;
        permit2 = permit2_;
        hook = hook_;
        socialVault = socialVault_;
        locker = new ProtocolLPLocker(positionManager_, owner_, lpCollector_, lpFeeRecipient_);
        vault = new VestingVault();
        bonding = new BondingCurve(address(hook_), hook_.whype());
        for (uint256 i; i < quoteAssets.length; ++i) {
            _setQuote(quoteAssets[i], true);
        }
    }

    // ───────────────────────── admin (future launches only) ─────────────────────────

    /// Without an owner the bonding reference could never be refreshed, and bonding launches would stop for good.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function setQuoteAsset(address asset, bool allowed) external onlyOwner {
        _setQuote(asset, allowed);
    }

    /// The bonding reference start market cap, in WHYPE wei, for future bonding launches only.
    function setRefStartMcap(uint256 startMcap) external onlyOwner {
        uint256 old = refStartMcap;
        if (old != 0 && block.timestamp < refUpdatedAt + REF_COOLDOWN) revert RefCooldown();
        // Within bounds, and at most 2x up or down per update, so one update can't reprice launches wildly.
        if (
            startMcap < MIN_REF_START_MCAP || startMcap > MAX_REF_START_MCAP
                || (old != 0 && (startMcap > old * 2 || startMcap < old / 2))
        ) revert BadRef();
        refStartMcap = startMcap;
        refUpdatedAt = uint64(block.timestamp);
        emit RefStartMcapSet(startMcap);
    }

    function _setQuote(address asset, bool allowed) private {
        if (asset.code.length == 0) revert ZeroAddress();
        isQuoteAsset[asset] = allowed;
        emit QuoteAssetSet(asset, allowed);
    }

    // ───────────────────────── launch ─────────────────────────

    function launch(LaunchParams calldata p)
        external
        payable
        nonReentrant
        returns (uint256 id, address token, uint256 tokensBought)
    {
        if (!isQuoteAsset[p.quote]) revert QuoteNotAllowed();
        if (p.totalSupply < MIN_SUPPLY || p.totalSupply > MAX_SUPPLY) revert BadSupply();
        if (p.startTick % TICK_SPACING != 0) revert BadTick();
        PoolKey memory key;
        bool tokenIs0;
        Launch storage l;
        (id, token, key, tokenIs0, l) = _start(p);

        // The whole supply goes to the pool: nobody, creator included, gets free tokens.
        (uint256 positionId, uint128 liquidity) = _seedLiquidity(key, tokenIs0, p.startTick, p.totalSupply);
        uint256 used = p.totalSupply - IERC20(token).balanceOf(address(this));
        l.positionId = positionId;
        l.liquidity = liquidity;
        l.liquidityTokens = used;
        l.pureFair = true;

        // LP rounding dust (about 1/sqrt(price) wei) is burned so nothing stays with the factory. Before the buy, so
        // the factory's balance is only dust here.
        uint256 dust = IERC20(token).balanceOf(address(this));
        if (dust != 0) IERC20(token).transfer(DEAD, dust);
        l.burnedDust = dust;

        emit Launched(id, token, msg.sender, p.quote, l.poolId, positionId, p.totalSupply, used, p.startTick, true);

        if (msg.value != 0) {
            IWETH(p.quote).deposit{value: msg.value}();
            uint256 out = abi.decode(poolManager.unlock(abi.encode(key, tokenIs0, msg.value)), (uint256));
            tokensBought = _initialBuy(id, l, p, out);
        }
    }

    /// @notice Dual Launch, bonding mode: the token trades on the BondingCurve contract from the reference start market
    /// cap until it graduates into its v4 pool. Same parameters as `launch`, with the supply fixed at BONDING_SUPPLY,
    /// WHYPE as quote and startTick 0 (the curve sets every price). The creator's launch buy (msg.value) goes through
    /// the curve with the same cap and lock options. The launch reverts unless the reference start market cap at
    /// execution is within the creator's [minStartMcap, maxStartMcap], so a reference changed after signing can't
    /// reprice it.
    function launchBonding(LaunchParams calldata p, uint256 minStartMcap, uint256 maxStartMcap)
        external
        payable
        nonReentrant
        returns (uint256 id, address token, uint256 tokensBought)
    {
        if (p.quote != hook.whype()) revert QuoteNotAllowed();
        if (p.totalSupply != BONDING_SUPPLY) revert BadSupply();
        if (p.startTick != 0) revert BadTick();
        uint256 startMcap = refStartMcap;
        if (startMcap == 0 || block.timestamp > refUpdatedAt + REF_MAX_AGE) revert StaleRef();
        if (startMcap < minStartMcap || startMcap > maxStartMcap) revert RefOutOfBounds();
        PoolKey memory key;
        Launch storage l;
        (id, token, key,, l) = _start(p);
        l.bonding = true;
        IERC20(token).transfer(address(bonding), p.totalSupply);
        bonding.open(token, id, l.poolId, p.totalSupply, startMcap, p.buyFeeBps, p.sellFeeBps);

        emit Launched(id, token, msg.sender, p.quote, l.poolId, 0, p.totalSupply, 0, 0, false);

        if (msg.value != 0) {
            uint256 out = bonding.buy{value: msg.value}(token, 0, 0, block.timestamp);
            tokensBought = _initialBuy(id, l, p, out);
        }
    }

    /// Checks shared by both modes, then deploys the token, binds a social recipient, registers the pool's fees with
    /// the hook and records the launch.
    function _start(LaunchParams calldata p)
        private
        returns (uint256 id, address token, PoolKey memory key, bool tokenIs0, Launch storage l)
    {
        if (p.feeRecipient == address(0)) revert ZeroAddress();
        if (_isInfrastructure(p.feeRecipient)) revert BadRecipient();
        bool social = p.shareKind != SHARE_WALLET;
        if (social) {
            // A social recipient is named by provider and user id only; its fees go to the vault, which pays WHYPE
            // only, so the pool must be quoted in WHYPE.
            if (
                p.shareKind > SHARE_X || p.shareSocialId == 0 || p.shareRecipient != address(0) || p.shareBps == 0
                    || p.quote != hook.whype()
            ) revert BadShares();
        } else {
            if (p.shareSocialId != 0) revert BadShares();
            if ((p.shareBps == 0) != (p.shareRecipient == address(0))) revert BadShares();
            if (p.shareRecipient != address(0) && _isInfrastructure(p.shareRecipient)) revert BadRecipient();
        }
        // The creator side goes to one destination (100%) or two (any split): never three, never unallocated.
        uint256 split = uint256(p.rewardBps) + p.shareBps;
        if (split > BPS || (p.rewardBps != 0 && p.shareBps != 0 && split != BPS)) revert BadShares();
        if (p.shareRecipient == p.feeRecipient) revert BadRecipient();
        if (
            p.lockBps > BPS
                || (p.lockBps != 0 && (msg.value == 0 || p.lockDuration < MIN_LOCK || p.lockDuration > MAX_LOCK))
        ) {
            revert BadLock();
        }

        id = _launches.length;
        token = _deployToken(p);
        tokenIs0 = token < p.quote;
        key = _poolKey(token, p.quote, tokenIs0);

        address shareTo = social ? address(socialVault) : p.shareRecipient;
        if (social) socialVault.bind(key.toId(), p.shareKind, p.shareSocialId);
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
                shareRecipient: shareTo,
                shareSocial: social
            })
        );

        l = _launches.push();
        l.token = token;
        l.creator = msg.sender;
        l.quote = p.quote;
        l.poolId = key.toId();
        l.liquidityBps = uint16(BPS);
        l.buyFeeBps = p.buyFeeBps;
        l.sellFeeBps = p.sellFeeBps;
        l.rewardBps = p.rewardBps;
        l.feeRecipient = p.feeRecipient;
        l.shareRecipient = shareTo;
        l.shareBps = p.shareBps;
        l.shareKind = p.shareKind;
        l.shareSocialId = p.shareSocialId;
        l.launchedAt = uint64(block.timestamp);
        launchIdOf[token] = id + 1;
    }

    function _poolKey(address token, address quote, bool tokenIs0) private view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(tokenIs0 ? token : quote),
            currency1: Currency.wrap(tokenIs0 ? quote : token),
            fee: LP_FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(hook))
        });
    }

    /// @notice The bonding contract only, when a launch's curve graduates, after sending it `tokens` and `quote` (from
    /// its reserve accounting): opens the pool at their ratio, which is the curve's last price, with one full-range
    /// position owned by the permanent locker. Token dust is burned; any WHYPE left here goes to the protocol vault.
    /// Tokens or WHYPE sent here beforehand go the same way and can't block it.
    function graduateBonding(uint256 id, uint256 tokens, uint256 quote) external {
        if (msg.sender != address(bonding)) revert OnlyBonding();
        Launch storage l = _launches[id];
        bool tokenIs0 = l.token < l.quote;
        (uint256 a0, uint256 a1) = tokenIs0 ? (tokens, quote) : (quote, tokens);
        uint160 sqrtP = uint160(Math.sqrt(Math.mulDiv(a1, 1 << 192, a0)));
        int24 maxUsable = TickMath.MAX_TICK / TICK_SPACING * TICK_SPACING;
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(
            sqrtP, TickMath.getSqrtPriceAtTick(-maxUsable), TickMath.getSqrtPriceAtTick(maxUsable), a0, a1
        );
        // What the mint takes is measured from balances, never as `tokens - leftover`: anyone can send this factory
        // tokens or WHYPE before graduation, and a leftover larger than the amounts would revert every attempt.
        uint256 tokensHeld = IERC20(l.token).balanceOf(address(this));
        uint256 quoteHeld = IERC20(l.quote).balanceOf(address(this));
        uint256 positionId =
            _mintLocked(_poolKey(l.token, l.quote, tokenIs0), sqrtP, -maxUsable, maxUsable, liquidity, a0, a1);
        uint256 dust = IERC20(l.token).balanceOf(address(this));
        if (dust != 0) IERC20(l.token).transfer(DEAD, dust);
        uint256 quoteLeft = IERC20(l.quote).balanceOf(address(this));
        if (quoteLeft != 0) IERC20(l.quote).transfer(FairLaunchHook(address(hook)).protocolVault(), quoteLeft);
        l.positionId = positionId;
        l.liquidity = liquidity;
        l.liquidityTokens = tokensHeld - dust;
        l.burnedDust = dust;
        emit BondingGraduated(id, positionId, liquidity, tokensHeld - dust, quoteHeld - quoteLeft);
    }

    /// The creator's launch buy, after it bought `out` tokens with msg.value: through the pool (Direct; the hook
    /// charges its fee as on any buy, the pool its LP fee) or the curve (Bonding, same fee). Checks slippage and the
    /// cap, then locks lockBps of the tokens in the vault and sends the rest to the creator.
    function _initialBuy(uint256 id, Launch storage l, LaunchParams calldata p, uint256 out) private returns (uint256) {
        if (out < p.minTokensOut) revert Slippage();
        if (out > p.totalSupply * MAX_INITIAL_BUY_BPS / BPS) revert BuyTooLarge();
        uint256 locked = out * p.lockBps / BPS;
        uint64 until;
        uint256 sid;
        if (locked != 0) {
            until = uint64(block.timestamp) + p.lockDuration;
            IERC20(l.token).transfer(address(vault), locked);
            // A plain lock: nothing before `until`, everything at `until` (cliff == end).
            sid = vault.create(l.token, msg.sender, uint128(locked), until, until);
        }
        if (out > locked) IERC20(l.token).transfer(msg.sender, out - locked);
        l.initialBuyQuote = msg.value;
        l.initialBuyTokens = out;
        l.lockedTokens = locked;
        l.lockScheduleId = sid;
        l.lockUntil = until;
        emit InitialBuy(id, msg.sender, msg.value, out, locked, sid, until);
        return out;
    }

    /// PoolManager callback for the launch buy only: this contract calls unlock nowhere else, and only the
    /// PoolManager can call it. Exact-in quote -> token, with no price limit (the cap and minTokensOut bound it); a
    /// partial fill reverts in the hook.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert OnlyPoolManager();
        (PoolKey memory key, bool tokenIs0, uint256 amountIn) = abi.decode(data, (PoolKey, bool, uint256));
        bool zeroForOne = !tokenIs0; // quote in
        BalanceDelta d = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        (Currency quote, Currency tok) = tokenIs0 ? (key.currency1, key.currency0) : (key.currency0, key.currency1);
        int128 q = tokenIs0 ? d.amount1() : d.amount0();
        int128 t = tokenIs0 ? d.amount0() : d.amount1();
        uint256 owed = uint256(uint128(-q));
        uint256 out = uint256(uint128(t));
        poolManager.sync(quote);
        IERC20(Currency.unwrap(quote)).transfer(address(poolManager), owed);
        poolManager.settle();
        poolManager.take(tok, address(this), out);
        return abi.encode(out);
    }

    /// Protocol and Uniswap contracts can never use tokens sent to them: they would be stranded, or (PoolManager)
    /// credited to whoever syncs and settles first, since vault release and LP fee collection are permissionless.
    function _isInfrastructure(address a) private view returns (bool) {
        return a == address(poolManager) || a == address(positionManager) || a == address(permit2) || a == address(hook)
            || a == address(locker) || a == address(vault) || a == address(socialVault) || a == address(this)
            || a == address(bonding) || a == DEAD;
    }

    function _deployToken(LaunchParams calldata p) private returns (address) {
        address[] memory excluded = new address[](8);
        excluded[0] = address(poolManager);
        excluded[1] = address(positionManager);
        excluded[2] = address(this);
        excluded[3] = address(vault);
        excluded[4] = address(locker);
        excluded[5] = address(hook);
        excluded[6] = DEAD;
        excluded[7] = address(bonding); // holds a bonding launch's unsold supply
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

    function _seedLiquidity(PoolKey memory key, bool tokenIs0, int24 startTick, uint256 amount)
        private
        returns (uint256 positionId, uint128 liquidity)
    {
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
        positionId = _mintLocked(key, sqrtP, lower, upper, liquidity, tokenIs0 ? amount : 0, tokenIs0 ? 0 : amount);
    }

    /// Initializes the pool at sqrtP and mints one position of `liquidity` (paying at most a0/a1) to the locker, which
    /// registers it: locked forever, its LP fees to the protocol.
    function _mintLocked(
        PoolKey memory key,
        uint160 sqrtP,
        int24 lower,
        int24 upper,
        uint128 liquidity,
        uint256 a0,
        uint256 a1
    ) private returns (uint256 positionId) {
        poolManager.initialize(key, sqrtP);
        _permit(key.currency0, a0);
        _permit(key.currency1, a1);

        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(key, lower, upper, uint256(liquidity), a0, a1, address(locker), bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1);
        positionId = positionManager.nextTokenId();
        positionManager.modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(Actions.MINT_POSITION), uint8(Actions.SETTLE_PAIR)), params),
            block.timestamp
        );

        locker.register(positionId);
        if (positionManager.getPositionLiquidity(positionId) != liquidity) revert LockFailed();
    }

    function _permit(Currency c, uint256 amount) private {
        if (amount == 0) return;
        address t = Currency.unwrap(c);
        IERC20(t).approve(address(permit2), amount);
        permit2.approve(t, address(positionManager), uint160(amount), uint48(block.timestamp));
    }

    // ───────────────────────── views ─────────────────────────

    function launchCount() external view returns (uint256) {
        return _launches.length;
    }

    function getLaunch(uint256 id) external view returns (Launch memory) {
        return _launches[id];
    }
}
