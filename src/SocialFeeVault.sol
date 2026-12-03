// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// @title SocialFeeVault (MOPSY v2)
/// @notice Holds the WHYPE fee share a creator allocated to a GitHub or X account, until that account's owner claims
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
/// The owner (the Owner Safe) can only rotate the attester and pause or resume claims. Nobody can move an account's
/// balance anywhere but to a claim authorized for that account: there is no sweep, no admin withdrawal and no expiry.
contract SocialFeeVault is Ownable2Step, EIP712 {
    using SafeERC20 for IERC20;

    uint8 public constant GITHUB = 1;
    uint8 public constant X = 2;
    uint256 public constant MAX_AUTH_TTL = 15 minutes;
    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(uint8 provider,uint64 userId,address to,uint64 nonce,uint64 deadline)");

    IERC20 public immutable whype;
    address public immutable factory;
    address public immutable hook;

    address public attester;
    bool public claimsPaused;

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

    constructor(IERC20 whype_, address factory_, address hook_, address owner_, address attester_)
        Ownable(owner_)
        EIP712("MOPSY Social Fees", "1")
    {
        if (address(whype_).code.length == 0 || factory_ == address(0) || hook_ == address(0)) {
            revert BadAddress();
        }
        whype = whype_;
        factory = factory_;
        hook = hook_;
        _setAttester(attester_);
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

    /// After the hook transferred `amount` WHYPE here for a bound pool. Never paused: a paused vault must not block
    /// the pool's other payouts (creator wallet, holders).
    function credit(PoolId poolId, uint256 amount) external {
        if (msg.sender != hook) revert OnlyHook();
        bytes32 key = accountOf[poolId];
        if (key == bytes32(0)) revert NotBound();
        _accounts[key].accrued += SafeCast.toUint128(amount);
        emit Credited(key, poolId, amount);
    }

    // ───────────────────────── claims ─────────────────────────

    /// @notice Claim everything `provider`/`userId` has accrued, to the caller, with the attester's authorization.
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
        a.claimed = a.accrued;
        a.nonce = nonce + 1;
        whype.safeTransfer(msg.sender, amount);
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

    // ───────────────────────── owner ─────────────────────────

    function setAttester(address next) external onlyOwner {
        _setAttester(next);
    }

    /// Emergency brake for a compromised attester: stops claims, never credits.
    function setClaimsPaused(bool paused) external onlyOwner {
        claimsPaused = paused;
        emit ClaimsPausedSet(paused);
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function _setAttester(address next) private {
        if (next == address(0)) revert BadAddress();
        emit AttesterSet(attester, next);
        attester = next;
    }
}
