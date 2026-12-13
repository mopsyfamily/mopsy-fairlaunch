// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// @title SocialFeeVaultV3 (MOPSY V3: fees in the V3 quote asset, MOPSY)
/// @notice SocialFeeVault (V2) with the paid asset named `quote` and the claim window's floor set at deployment
/// (V2 fixes it at 10 WHYPE, which in MOPSY would be meaningless). Everything else is V2's, unchanged.
/// Holds the quote fee share a creator allocated to a GitHub or X account, until that account's owner claims
/// it. Accounts are keyed by the provider and its immutable numeric user id, never by the (mutable) username, and
/// need no registration before a launch credits them.
///
/// Flow: the factory binds a pool to an account at launch; the hook credits that account whenever it distributes
/// the pool's fees; the account's owner signs in with the provider (OAuth, off chain), proves a wallet, and receives
/// a short-lived EIP-712 authorization from the attester, which this contract verifies.
///
/// A claim pays everything the account has accrued to `to`, which must be the caller. The authorization is bound to
/// this chain and contract (EIP-712 domain), to the provider and user id, to `to`, to the account's next nonce
/// (single use) and to a deadline at most MAX_AUTH_TTL ahead.
///
/// Trust: whoever controls the attester key can authorize a claim for any account to any wallet. There is no sweep, no
/// admin withdrawal and no expiry, but the attester is trusted. These limits bound the damage, they do not remove it:
/// - Rotation is delayed: the owner (the Owner Safe) proposes a new attester, which takes effect only after
///   ATTESTER_DELAY, and the guardian (a separate Safe) can cancel it in between. Only the guardian can hand on its role.
/// - Outflow is limited: all claims together pay at most WINDOW_BPS of what the vault owes (plus what it paid out in
///   the window) in any rolling WINDOW, or the floor if larger. Larger claims pay what fits; the rest stays owed.
/// - The owner or the guardian can pause claims at once; only the guardian can resume them.
/// Residual risks: a stolen attester key takes up to one window's budget before a pause; the owner and the guardian
/// together can install any attester after the delay; either can keep claims paused (funds stay, claims wait).
contract SocialFeeVaultV3 is Ownable2Step, EIP712 {
    using SafeERC20 for IERC20;
    using Checkpoints for Checkpoints.Trace208;

    uint8 public constant GITHUB = 1;
    uint8 public constant X = 2;
    uint256 public constant MAX_AUTH_TTL = 15 minutes;
    uint256 public constant ATTESTER_DELAY = 48 hours;
    uint256 public constant WINDOW = 24 hours;
    uint256 public constant WINDOW_BPS = 2_000; // 20%
    /// Claim budget floor per window, in quote units, never more than is owed. Fixed at deployment.
    uint256 public immutable windowFloor;
    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(uint8 provider,uint64 userId,address to,uint64 nonce,uint64 deadline)");

    IERC20 public immutable quote;
    address public immutable factory;
    address public immutable hook;

    address public attester;
    bool public claimsPaused;
    address public guardian;
    address public pendingAttester;
    uint64 public pendingAttesterAt; // when pendingAttester may be accepted
    /// Credited and not yet claimed, over all accounts. Direct transfers to this contract never count.
    uint256 public totalOwed;
    /// Cumulative quote paid by claims, checkpointed by timestamp: the outflow of the last WINDOW is exact.
    Checkpoints.Trace208 private _paid;

    struct Account {
        uint128 accrued; // everything ever credited
        uint128 claimed; // everything ever paid out
        uint64 nonce; // claims made (the next authorization must carry this value)
    }

    mapping(bytes32 => Account) private _accounts;
    /// The account a pool's social share goes to (zero = not a social pool).
    mapping(PoolId => bytes32) public accountOf;

    event Bound(PoolId indexed poolId, bytes32 indexed account, uint8 provider, uint64 userId);
    event Credited(bytes32 indexed account, PoolId indexed poolId, uint256 amount);
    event Claimed(bytes32 indexed account, address indexed to, uint256 amount, uint64 nonce);
    event AttesterSet(address indexed previous, address indexed next);
    event AttesterProposed(address indexed next, uint256 readyAt);
    event AttesterCancelled(address indexed next, address indexed by);
    event GuardianSet(address indexed previous, address indexed next);
    event ClaimsPausedSet(bool paused);

    error OnlyFactory();
    error OnlyHook();
    error BadProvider();
    error BadUserId();
    error AlreadyBound();
    error NotBound();
    error BadAddress();
    error ClaimsPaused();
    error Expired();
    error DeadlineTooFar();
    error BadSignature();
    error NothingToClaim();
    error RenounceDisabled();
    error OnlyGuardian();
    error OnlyOwnerOrGuardian();
    error NoPendingAttester();
    error AttesterDelay();
    error ClaimLimit();

    constructor(
        IERC20 quote_,
        uint256 windowFloor_,
        address factory_,
        address hook_,
        address owner_,
        address attester_,
        address guardian_
    ) Ownable(owner_) EIP712("MOPSY Social Fees", "1") {
        if (address(quote_).code.length == 0 || factory_ == address(0) || hook_ == address(0) || windowFloor_ == 0) {
            revert BadAddress();
        }
        quote = quote_;
        windowFloor = windowFloor_;
        factory = factory_;
        hook = hook_;
        _setAttester(attester_);
        _setGuardian(guardian_);
    }

    /// The account key for a provider's user id.
    function accountKey(uint8 provider, uint64 userId) public pure returns (bytes32) {
        return keccak256(abi.encode(provider, userId));
    }

    function account(uint8 provider, uint64 userId)
        external
        view
        returns (uint256 accrued, uint256 claimed, uint64 nonce)
    {
        Account memory a = _accounts[accountKey(provider, userId)];
        return (a.accrued, a.claimed, a.nonce);
    }

    function claimable(uint8 provider, uint64 userId) external view returns (uint256) {
        Account memory a = _accounts[accountKey(provider, userId)];
        return a.accrued - a.claimed;
    }

    // ───────────────────────── factory and hook ─────────────────────────

    /// At launch: the pool's social share goes to this account from now on. Fixed forever.
    function bind(PoolId poolId, uint8 provider, uint64 userId) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (provider != GITHUB && provider != X) revert BadProvider();
        if (userId == 0) revert BadUserId();
        if (accountOf[poolId] != bytes32(0)) revert AlreadyBound();
        bytes32 key = accountKey(provider, userId);
        accountOf[poolId] = key;
        emit Bound(poolId, key, provider, userId);
    }

    /// After the hook transferred `amount` quote here for a bound pool. Never paused: a paused vault must not block
    /// the pool's other payouts (creator wallet, holders).
    function credit(PoolId poolId, uint256 amount) external {
        if (msg.sender != hook) revert OnlyHook();
        bytes32 key = accountOf[poolId];
        if (key == bytes32(0)) revert NotBound();
        _accounts[key].accrued += SafeCast.toUint128(amount);
        totalOwed += amount;
        emit Credited(key, poolId, amount);
    }

    // ───────────────────────── claims ─────────────────────────

    /// @notice Claim what `provider`/`userId` is owed, to the caller, with the attester's authorization: everything, or
    /// as much as the outflow limit allows now (the rest stays owed and needs a new authorization). The nonce advances
    /// on every payout, so an authorization pays at most once.
    function claim(uint8 provider, uint64 userId, uint64 deadline, bytes calldata signature)
        external
        returns (uint256 amount)
    {
        if (claimsPaused) revert ClaimsPaused();
        if (block.timestamp > deadline) revert Expired();
        if (deadline > block.timestamp + MAX_AUTH_TTL) revert DeadlineTooFar();
        bytes32 key = accountKey(provider, userId);
        Account storage a = _accounts[key];
        uint64 nonce = a.nonce;
        bytes32 digest =
            _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, provider, userId, msg.sender, nonce, deadline)));
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != attester) revert BadSignature();
        amount = a.accrued - a.claimed;
        if (amount == 0) revert NothingToClaim();
        uint256 room = available();
        if (room == 0) revert ClaimLimit();
        if (amount > room) amount = room;
        a.claimed += uint128(amount); // amount <= accrued - claimed
        a.nonce = nonce + 1;
        totalOwed -= amount;
        _paid.push(uint48(block.timestamp), _paid.latest() + uint208(amount));
        quote.safeTransfer(msg.sender, amount);
        emit Claimed(key, msg.sender, amount, nonce);
    }

    /// The EIP-712 digest an attester signs (for off-chain tooling and tests).
    function claimDigest(uint8 provider, uint64 userId, address to, uint64 nonce, uint64 deadline)
        external
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, provider, userId, to, nonce, deadline)));
    }

    /// quote paid by claims in the last WINDOW (exact, to the second).
    function paidInWindow() public view returns (uint256) {
        uint48 since = block.timestamp > WINDOW ? uint48(block.timestamp - WINDOW) : 0;
        return _paid.latest() - _paid.upperLookupRecent(since);
    }

    /// What all claims together can still be paid now. The budget is WINDOW_BPS of what was owed over the window
    /// (owed now plus paid in the window), or windowFloor if larger, but never more than that.
    function available() public view returns (uint256) {
        uint256 paid = paidInWindow();
        uint256 base = totalOwed + paid;
        uint256 budget = base * WINDOW_BPS / 10_000;
        uint256 floor = base < windowFloor ? base : windowFloor;
        if (budget < floor) budget = floor;
        return budget > paid ? budget - paid : 0;
    }

    /// What a claim for this account would pay right now.
    function claimableNow(uint8 provider, uint64 userId) external view returns (uint256) {
        Account memory a = _accounts[accountKey(provider, userId)];
        uint256 owed = a.accrued - a.claimed;
        uint256 room = available();
        return owed < room ? owed : room;
    }

    // ───────────────────────── owner and guardian ─────────────────────────

    /// Starts a rotation; the owner can accept it after ATTESTER_DELAY. Replaces any pending proposal (and its clock).
    function proposeAttester(address next) external onlyOwner {
        if (next == address(0)) revert BadAddress();
        pendingAttester = next;
        uint256 readyAt = block.timestamp + ATTESTER_DELAY;
        pendingAttesterAt = uint64(readyAt);
        emit AttesterProposed(next, readyAt);
    }

    /// From now on only the new attester's authorizations verify; the old key's are void.
    function acceptAttester() external onlyOwner {
        address next = pendingAttester;
        if (next == address(0)) revert NoPendingAttester();
        if (block.timestamp < pendingAttesterAt) revert AttesterDelay();
        delete pendingAttester;
        delete pendingAttesterAt;
        _setAttester(next);
    }

    /// The guardian's veto (or the owner withdrawing its own proposal).
    function cancelAttester() external {
        if (msg.sender != guardian && msg.sender != owner()) revert OnlyOwnerOrGuardian();
        address next = pendingAttester;
        if (next == address(0)) revert NoPendingAttester();
        delete pendingAttester;
        delete pendingAttesterAt;
        emit AttesterCancelled(next, msg.sender);
    }

    /// Emergency brake (owner or guardian): stops claims, never credits.
    function pauseClaims() external {
        if (msg.sender != guardian && msg.sender != owner()) revert OnlyOwnerOrGuardian();
        claimsPaused = true;
        emit ClaimsPausedSet(true);
    }

    /// Only the guardian resumes claims, so the owner alone cannot undo a pause.
    function resumeClaims() external {
        if (msg.sender != guardian) revert OnlyGuardian();
        claimsPaused = false;
        emit ClaimsPausedSet(false);
    }

    /// Only the guardian hands on its role, so the owner cannot remove the veto.
    function setGuardian(address next) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        _setGuardian(next);
    }

    /// The owner and the guardian stay two parties: never proposed, accepted or handed on to the same address.
    function transferOwnership(address newOwner) public override onlyOwner {
        if (newOwner == guardian) revert BadAddress();
        super.transferOwnership(newOwner);
    }

    function acceptOwnership() public override {
        if (msg.sender == guardian) revert BadAddress();
        super.acceptOwnership();
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function _setGuardian(address next) private {
        if (next == address(0) || next == owner() || next == pendingOwner()) revert BadAddress();
        emit GuardianSet(guardian, next);
        guardian = next;
    }

    function _setAttester(address next) private {
        if (next == address(0)) revert BadAddress();
        emit AttesterSet(attester, next);
        attester = next;
    }
}
