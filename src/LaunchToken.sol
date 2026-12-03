// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

interface IRewardSource {
    function distributeToken(address token) external;
}

/// @title LaunchToken (MOPSY, mopsy.family)
/// @notice Fixed-supply ERC20: minted once in the constructor, no mint, burn, owner, pause or transfer tax.
/// Optionally pays holder rewards in `rewardToken`, funded only by the launch hook from trading fees.
/// Rewards use the magnified-dividend pattern: pro-rata to balance. Each holder's rewards can be claimed by the holder
/// or pushed to the holder by anyone in batches (`payout`, run by a keeper): both pay the same accrued amount, only to
/// the holder, and record it in claimedRewards, so nothing is ever paid twice.
/// Each fee's holder share is streamed over REWARD_DURATION (StakingRewards-style rate, extended by every new fee):
/// a holder earns in proportion to balance x time held while the stream runs. Holding for zero time earns nothing,
/// so tokens borrowed for one transaction or a few blocks (any flash loan, from any source) capture ~nothing; taking
/// a share means holding, and paying to borrow, for the stream's duration.
/// Infrastructure addresses (PoolManager, locker, vault, ...) are excluded at construction so pool reserves and
/// locked tokens never earn rewards. The excluded set can never change.
contract LaunchToken is ERC20 {
    using SafeERC20 for IERC20;

    uint256 private constant MAG = 2 ** 128;
    /// Rewards are refused (the hook pays them to the fee recipient instead) while less than 1/1e6 of supply is
    /// eligible. This bounds magPerShare: magPerShare * balance <= totalRewards * 2^128 * 1e6 < 2^255 for any
    /// reward total below ~1.7e32 wei. SafeCast turns anything beyond that into a revert, never wrong accounting.
    uint256 private constant MIN_ELIGIBLE_DIVISOR = 1e6;
    /// Each fee's holder share is paid out evenly over this period (rolled together with what is still streaming).
    uint256 public constant REWARD_DURATION = 1 hours;

    address public immutable hook;
    /// address(0) when holder rewards are disabled for this launch.
    IERC20 public immutable rewardToken;

    mapping(address => bool) public isExcluded;
    uint256 public excludedSupply;
    /// Starts at 1, not 0, as do lastAccrual and periodFinish (set at construction): settling the stream inside
    /// a swap then never pays a zero -> non-zero storage write, so its gas barely depends on how much time has
    /// passed since the wallet estimated it. The 1 is absorbed by each holder's correction like any other value.
    uint256 public magPerShare = 1;
    uint256 public totalRewardsReceived;
    /// Stream state: rewards per second, magnified by 2^128; the stream runs until periodFinish.
    uint256 public rewardRateMag;
    uint256 public periodFinish;
    uint256 public lastAccrual;
    mapping(address => int256) private _corrections;
    mapping(address => uint256) public claimedRewards;

    event RewardsAdded(uint256 amount, uint256 magPerShare);
    event RewardsClaimed(address indexed holder, uint256 amount);
    /// A pushed payout whose transfer failed: nothing was recorded, the holder keeps the amount (claim or retry).
    event PayoutFailed(address indexed holder, uint256 amount);

    error OnlyHook();
    error RewardsDisabled();

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 supply,
        address mintTo,
        address hook_,
        address rewardToken_,
        address[] memory excluded
    ) ERC20(name_, symbol_) {
        hook = hook_;
        rewardToken = IERC20(rewardToken_);
        lastAccrual = block.timestamp;
        periodFinish = block.timestamp;
        for (uint256 i; i < excluded.length; ++i) {
            isExcluded[excluded[i]] = true;
        }
        // Tokens sent to the token contract itself can never be moved or claimed for: they must not dilute holders.
        isExcluded[address(this)] = true;
        _mint(mintTo, supply);
    }

    function eligibleSupply() public view returns (uint256) {
        return totalSupply() - excludedSupply;
    }

    /// @notice Called by the hook when it allocates `amount` of rewardToken to holders (paid in later via the
    /// hook's distribute). Returns false, crediting nobody, when too little supply is eligible. The amount is added
    /// to the stream: whatever is still unstreamed plus `amount` is paid out over the next REWARD_DURATION.
    function notifyReward(uint256 amount) external returns (bool) {
        if (msg.sender != hook) revert OnlyHook();
        uint256 eligible = eligibleSupply();
        if (eligible == 0 || eligible < totalSupply() / MIN_ELIGIBLE_DIVISOR) return false;
        _accrue();
        totalRewardsReceived += amount;
        uint256 leftover = block.timestamp < periodFinish ? (periodFinish - block.timestamp) * rewardRateMag : 0;
        // Rounding dust (< 1 wei per stream) stays in this contract.
        rewardRateMag = (amount * MAG + leftover) / REWARD_DURATION;
        lastAccrual = block.timestamp;
        periodFinish = block.timestamp + REWARD_DURATION;
        emit RewardsAdded(amount, magPerShare);
        return true;
    }

    /// magPerShare including what has streamed since the last accrual. While too little supply is eligible the
    /// stream is paused rather than lost (`paused`: _accrue pushes periodFinish back by the paused time), which also
    /// keeps the MIN_ELIGIBLE_DIVISOR overflow bound.
    function _currentMag() private view returns (uint256 mag, uint256 until, bool paused) {
        mag = magPerShare;
        until = block.timestamp < periodFinish ? block.timestamp : periodFinish;
        if (until <= lastAccrual) return (mag, lastAccrual, false);
        uint256 eligible = eligibleSupply();
        if (eligible != 0 && eligible >= totalSupply() / MIN_ELIGIBLE_DIVISOR) {
            mag += (until - lastAccrual) * rewardRateMag / eligible;
        } else {
            paused = true;
        }
    }

    function _accrue() private {
        (uint256 mag, uint256 until, bool paused) = _currentMag();
        if (paused) {
            // Nothing streamed while paused: the unstreamed remainder restarts from now. (Shifting periodFinish by
            // `until - lastAccrual` back-dated lastAccrual once a pause outlasted periodFinish, and the next
            // accrual then paid that gap to whoever held at that moment, with no time held.)
            periodFinish = block.timestamp + (periodFinish - lastAccrual);
            lastAccrual = block.timestamp;
            return;
        }
        magPerShare = mag;
        lastAccrual = until;
    }

    function claimable(address holder) public view returns (uint256) {
        if (isExcluded[holder]) return 0;
        (uint256 mag,,) = _currentMag();
        int256 acc = SafeCast.toInt256(mag * balanceOf(holder)) + _corrections[holder];
        return uint256(acc) / MAG - claimedRewards[holder];
    }

    function claimRewards() external returns (uint256 amount) {
        if (address(rewardToken) == address(0)) revert RewardsDisabled();
        _accrue();
        amount = claimable(msg.sender);
        if (amount == 0) return 0;
        claimedRewards[msg.sender] += amount;
        // Credited rewards may still sit in the PoolManager as hook claims; pull them in first.
        if (rewardToken.balanceOf(address(this)) < amount) IRewardSource(hook).distributeToken(address(this));
        rewardToken.safeTransfer(msg.sender, amount);
        emit RewardsClaimed(msg.sender, amount);
    }

    /// @notice Anyone may call (MOPSY runs a keeper that does, paying its own gas): pay each listed holder its accrued
    /// rewards, straight to the holder. Skips holders owed less than `minAmount` (dust not worth the gas), excluded
    /// addresses and repeats. A failed transfer is skipped and reported (PayoutFailed); the holder keeps the amount.
    /// The same accounting as claimRewards, so payouts and claims can never pay a holder twice.
    function payout(address[] calldata holders, uint256 minAmount) external returns (uint256 paid) {
        if (address(rewardToken) == address(0)) revert RewardsDisabled();
        _accrue();
        uint256 n = holders.length;
        uint256[] memory amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address h = holders[i];
            uint256 a = claimable(h);
            if (a == 0 || a < minAmount) continue;
            amounts[i] = a;
            claimedRewards[h] += a; // a repeated holder now reads 0 and is skipped
            paid += a;
        }
        if (paid == 0) return 0;
        // Credited rewards may still sit in the PoolManager as hook claims; pull them in first.
        if (rewardToken.balanceOf(address(this)) < paid) IRewardSource(hook).distributeToken(address(this));
        for (uint256 i; i < n; ++i) {
            uint256 a = amounts[i];
            if (a == 0) continue;
            (bool ok, bytes memory ret) = address(rewardToken).call(abi.encodeCall(IERC20.transfer, (holders[i], a)));
            if (ok && (ret.length == 0 ? address(rewardToken).code.length != 0 : abi.decode(ret, (bool)))) {
                emit RewardsClaimed(holders[i], a);
            } else {
                claimedRewards[holders[i]] -= a;
                paid -= a;
                emit PayoutFailed(holders[i], a);
            }
        }
    }

    function _update(address from, address to, uint256 value) internal override {
        // Settle the stream at the balances and eligible supply from before this transfer. A launch without rewards
        // (rewardToken 0) is never sent any, so its stream never moves: skip the settlement and its gas.
        if (address(rewardToken) != address(0)) _accrue();
        super._update(from, to, value);
        int256 mag = SafeCast.toInt256(magPerShare * value);
        if (from != address(0)) {
            if (isExcluded[from]) excludedSupply -= value;
            else _corrections[from] += mag;
        }
        if (to != address(0)) {
            if (isExcluded[to]) excludedSupply += value;
            else _corrections[to] -= mag;
        }
    }
}
