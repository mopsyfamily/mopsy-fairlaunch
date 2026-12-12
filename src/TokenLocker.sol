// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

/// The parts of LaunchToken a lock uses to collect the holder rewards its tokens earn.
interface IHolderRewards {
    function rewardToken() external view returns (IERC20);
    function claimRewards() external returns (uint256);
}

/// @title TokenLock (MOPSY, mopsy.family)
/// @notice One lock or vesting schedule, created by TokenLocker. Nothing vests before `cliff`; from then on the amount
/// accrued linearly from `start` to `end` is claimable, everything at `end`. A plain lock is start < cliff == end.
/// Token, beneficiary and schedule are fixed at creation: nobody can withdraw early, shorten, cancel or redirect it,
/// and only the beneficiary can claim. The vested total is what the lock holds plus what was claimed, so tokens sent
/// here later vest on the same schedule.
/// Each lock is its own contract because a LaunchToken's reward exclusions are fixed when the token is created:
/// locked tokens keep earning holder rewards, and a separate address per lock keeps those rewards its beneficiary's.
/// They, and any other token sent here, go to the beneficiary at any time (claimRewards, sweep; anyone may call).
/// Locks are EIP-1167 clones of one implementation, which cost a fraction of a full deployment. Each clone is
/// initialized once, by the locker, in the transaction that creates it; the implementation itself can never be.
contract TokenLock {
    using SafeERC20 for IERC20;

    /// The TokenLocker that deployed the implementation: the only address that may initialize a clone.
    address public immutable locker;

    // Three slots: token + start + cliff, beneficiary + end, creator. Fixed by initialize, never written again.
    IERC20 public token;
    uint40 public start;
    uint40 public cliff;
    address public beneficiary;
    uint40 public end;
    address public creator;
    uint256 public claimed;

    event Claimed(address indexed beneficiary, uint256 amount);
    event Forwarded(address indexed asset, address indexed beneficiary, uint256 amount);

    error NotBeneficiary();
    error NothingToClaim();
    error LockedToken();
    error OnlyLocker();

    constructor() {
        locker = msg.sender;
        token = IERC20(address(1)); // the implementation stays uninitializable
    }

    /// @dev Called once by TokenLocker right after cloning; the token address is never zero afterwards.
    function initialize(
        IERC20 token_,
        address creator_,
        address beneficiary_,
        uint40 start_,
        uint40 cliff_,
        uint40 end_
    ) external {
        if (msg.sender != locker || address(token) != address(0)) revert OnlyLocker();
        token = token_;
        start = start_;
        cliff = cliff_;
        beneficiary = beneficiary_;
        end = end_;
        creator = creator_;
    }

    /// @notice Everything this lock has received so far: what it holds plus what was claimed.
    function total() public view returns (uint256) {
        return token.balanceOf(address(this)) + claimed;
    }

    function vestedAmount(uint256 timestamp) public view returns (uint256) {
        if (timestamp < cliff) return 0;
        if (timestamp >= end) return total();
        return total() * (timestamp - start) / (end - start);
    }

    function claimable() public view returns (uint256) {
        return vestedAmount(block.timestamp) - claimed;
    }

    /// @notice Withdraw everything vested so far to the beneficiary. Only the beneficiary may call.
    function claim() external returns (uint256 amount) {
        if (msg.sender != beneficiary) revert NotBeneficiary();
        amount = claimable();
        if (amount == 0) revert NothingToClaim();
        claimed += amount;
        emit Claimed(beneficiary, amount);
        token.safeTransfer(beneficiary, amount);
    }

    /// @notice For MOPSY launch tokens with holder rewards: claim what the locked tokens earned and forward it, with
    /// any rewards already pushed here by `payout`, to the beneficiary.
    function claimRewards() external returns (uint256) {
        IHolderRewards t = IHolderRewards(address(token));
        t.claimRewards();
        return _forward(t.rewardToken());
    }

    /// @notice Forward the whole balance of any token except the locked one to the beneficiary.
    function sweep(IERC20 asset) external returns (uint256) {
        return _forward(asset);
    }

    function _forward(IERC20 asset) private returns (uint256 amount) {
        if (asset == token) revert LockedToken();
        amount = asset.balanceOf(address(this));
        if (amount == 0) return 0;
        // A token reachable through a second address (a legacy proxy, a "double-entry" token) would pass the check
        // above: the locked total must not move. A claim nested in the transfer moves balance into `claimed`, not out.
        uint256 before = total();
        emit Forwarded(address(asset), beneficiary, amount);
        asset.safeTransfer(beneficiary, amount);
        if (total() < before) revert LockedToken();
    }
}

/// @title TokenLocker (MOPSY, mopsy.family)
/// @notice Lock or vest any ERC-20 at any time, before or after a launch. Each lock is a TokenLock contract that
/// holds the tokens itself. No owner, no fees, no upgrade path. Schedules end at most MAX_LOCK from creation, the
/// same bound as a lock made at launch.
contract TokenLocker {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_LOCK = 1460 days;
    /// The TokenLock every lock is a clone of.
    address public immutable implementation;

    struct LockInfo {
        address lock;
        address token;
        address creator;
        address beneficiary;
        uint40 start;
        uint40 cliff;
        uint40 end;
        uint256 total;
        uint256 claimed;
    }

    address[] private _locks;
    mapping(address => uint256[]) private _byBeneficiary;
    mapping(address => uint256[]) private _byCreator;
    mapping(address => uint256[]) private _byToken;

    event LockCreated(
        uint256 indexed id,
        address indexed token,
        address indexed beneficiary,
        address lock,
        address creator,
        uint256 amount,
        uint40 start,
        uint40 cliff,
        uint40 end
    );

    error ZeroAddress();
    error ZeroAmount();
    error InvalidSchedule();
    error UnknownLock();

    constructor() {
        implementation = address(new TokenLock());
    }

    /// @notice Lock `amount` of `token` (approve this contract first) until `unlockTime`; everything at once.
    function lockTokens(IERC20 token, address beneficiary, uint256 amount, uint40 unlockTime)
        external
        returns (uint256 id, address lock)
    {
        if (unlockTime <= block.timestamp) revert InvalidSchedule();
        // forge-lint: disable-next-line(unsafe-typecast) -- uint40 seconds lasts until year 36812
        uint40 nowTs = uint40(block.timestamp);
        return _create(token, beneficiary, amount, nowTs, unlockTime, unlockTime);
    }

    /// @notice Linear vesting from `start` to `end`. Nothing is claimable before `cliff`; at the cliff the amount
    /// accrued since `start` unlocks. `cliff == start` means pure linear.
    function createVesting(IERC20 token, address beneficiary, uint256 amount, uint40 start, uint40 cliff, uint40 end)
        external
        returns (uint256 id, address lock)
    {
        if (!(start <= cliff && cliff <= end && start < end && end > block.timestamp)) revert InvalidSchedule();
        return _create(token, beneficiary, amount, start, cliff, end);
    }

    function _create(IERC20 token, address beneficiary, uint256 amount, uint40 start, uint40 cliff, uint40 end)
        private
        returns (uint256 id, address lock)
    {
        if (address(token) == address(0) || beneficiary == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (end > block.timestamp + MAX_LOCK) revert InvalidSchedule();
        lock = Clones.clone(implementation);
        TokenLock(lock).initialize(token, msg.sender, beneficiary, start, cliff, end);
        token.safeTransferFrom(msg.sender, lock, amount);
        // What actually arrived, so a fee-on-transfer token never over-promises.
        uint256 received = token.balanceOf(lock);
        if (received == 0) revert ZeroAmount();
        id = _locks.length;
        _locks.push(lock);
        _byBeneficiary[beneficiary].push(id);
        _byCreator[msg.sender].push(id);
        _byToken[address(token)].push(id);
        emit LockCreated(id, address(token), beneficiary, lock, msg.sender, received, start, cliff, end);
    }

    function lockCount() external view returns (uint256) {
        return _locks.length;
    }

    function lockAddress(uint256 id) external view returns (address) {
        if (id >= _locks.length) revert UnknownLock();
        return _locks[id];
    }

    // shortcut: unpaginated id lists, fine until one address holds thousands of locks; add offset/limit then.
    function locksOfBeneficiary(address a) external view returns (uint256[] memory) {
        return _byBeneficiary[a];
    }

    function locksOfCreator(address a) external view returns (uint256[] memory) {
        return _byCreator[a];
    }

    function locksOfToken(address t) external view returns (uint256[] memory) {
        return _byToken[t];
    }

    /// @notice One lock's terms and progress.
    function getLock(uint256 id) external view returns (LockInfo memory) {
        if (id >= _locks.length) revert UnknownLock();
        return _info(_locks[id]);
    }

    /// @notice Batch read for explorers and apps: locks [from, from + count).
    function getLocks(uint256 from, uint256 count) external view returns (LockInfo[] memory out) {
        uint256 len = _locks.length;
        if (from >= len) return out;
        if (count > len - from) count = len - from;
        out = new LockInfo[](count);
        for (uint256 i; i < count; ++i) {
            out[i] = _info(_locks[from + i]);
        }
    }

    function _info(address a) private view returns (LockInfo memory) {
        TokenLock l = TokenLock(a);
        return LockInfo(
            address(l),
            address(l.token()),
            l.creator(),
            l.beneficiary(),
            l.start(),
            l.cliff(),
            l.end(),
            l.total(),
            l.claimed()
        );
    }
}
