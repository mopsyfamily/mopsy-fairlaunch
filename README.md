# MOPSY

Token launch platform for Elysium (chain 99901) on Uniswap v4. Intended domain: **mopsy.family**.

It is separate from Camel Vault: Camel's `CamelV4Locker` was read only as a reference for the fee-collection pattern (zero-liquidity `DECREASE_LIQUIDITY` + `TAKE_PAIR`). No Camel code, contract, branding or deployment is reused or touched.

## Frontend (`web/`)

The MOPSY site for mopsy.family is built with Next.js 16, TypeScript, Tailwind CSS 4, wagmi 3 and viem 2, with browser wallets only (no accounts). It has six pages: landing, Explore, Create, Token detail, My launches and Portfolio. They read the real contracts through ABIs generated from this Foundry build. See [web/README.md](web/README.md).

## Contracts (`src/`)

Contract names (`FairLaunchFactory`, `FairLaunchHook`, ...) are technical identifiers and are kept as they are. The hook address is mined from the hook's creation code, and the tests, deploy script and ABIs reference these names.

| Contract | Role | Admin |
|---|---|---|
| `FairLaunchFactory` | One-tx launch: token → hook registration → pool init → whole supply as LP to the locker → dust burn → optional creator buy (≤ 10%, optional lock) | Owner can only add/remove quote assets for **future** launches |
| `LaunchToken` | Fixed-supply ERC20, optional holder rewards in the quote asset | none |
| `FairLaunchHook` | v4 hook: buy/sell fees in WHYPE at a fixed tier (1/2/3/5%), with a constant 0.4% protocol part to the immutable treasury ([docs/FEES.md](docs/FEES.md)) | none |
| `ProtocolLPLocker` (v2) | Holds every launch LP NFT forever. Only callable action: collect LP fees (protocol revenue), by the collector only, to the fee recipient only | Owner (Safe) can only rotate the collector and the recipient |
| `SocialFeeVault` (v2) | Holds fee shares sent to GitHub or X accounts until their owners claim with an attester authorization ([docs/V2.md](docs/V2.md)) | Owner (Safe) can only rotate the attester and pause claims |
| `VestingVault` | Write-once locks of the creator's launch buy (released only at expiry, only to the creator) | none |

MOPSY's own contracts have no proxies, no upgrade paths and no pause. The quote assets are upgradeable by their issuer: see [docs/REWARDS.md](docs/REWARDS.md#upgradeable-quote-assets).

## Launch modes

- **No free tokens:** the whole supply goes into one single-sided LP position starting at `startTick`. LP rounding dust goes to `0x…dEaD`, recorded as `burnedDust`.
- **Creator launch buy (optional):** HYPE sent with `launch` is swapped through the pool in the same transaction (same curve and fees as any buyer), capped at 10% of supply. Any share of it can be locked in the vault for 1 day to 4 years. See [docs/CREATOR-BUY.md](docs/CREATOR-BUY.md).

The pool is created directly at the opening price, with no bonding curve. Pool settings: LP fee 1%, tick spacing 200, `startTick` given as the quote-per-token tick for either address ordering. Each launch's full configuration is stored on chain (`getLaunch`, `hook.getConfig`) and emitted in `Launched`.

## Fees

- **Always in the quote asset**, whatever the swap direction or exact-in/exact-out. Fees are held as PoolManager ERC-6909 claims.
- **Only on executed amounts.**
  - When the quote is the side the trader specifies (exact-in buy, exact-out sell), the hook checks the raw executed delta in `afterSwap`. A partial fill reverts with `PartialFill`, so nobody pays a fee on an amount that didn't trade.
  - When the quote is the other side (exact-in sell, exact-out buy), the fee is computed from the executed delta, so partial fills pay pro rata.
- **Holder rewards are streamed.** `rewardBps` of each fee's creator side (after the 0.4% protocol part) is added to a stream that pays holders over the next hour (`LaunchToken.REWARD_DURATION`), pro rata to balance and time held. The exact rules and risks are in [docs/REWARDS.md](docs/REWARDS.md). Consequences:
  - Tokens borrowed for a trade, from the PoolManager or anywhere else, are held for zero time and earn nothing.
  - Buyers who keep their tokens share in later streaming like any holder.
  - There is no stored pot. When less than 0.0001% of supply is eligible at the time of a trade, the holder share goes to `feeRecipient` instead. If holders drop below that mid-stream, the stream pauses and resumes later.
  - Every mode charges `bps` of the trader's gross quote amount (audit L-02).
- **Payout.** The permissionless `hook.distribute(poolId)` only moves quote that is already allocated: the holder part to the token contract, the rest to `feeRecipient`. `token.claimRewards()` triggers it automatically when needed.
- **Exclusions (fixed at deploy):** PoolManager, PositionManager, factory, vault, locker, hook and `0x…dEaD`. Pool reserves and locked or vesting tokens earn nothing. Vested tokens start earning when released.
- **LP fee (1%).** It accrues to the locked position and belongs to the protocol (v2). `locker.collectFees(tokenIds)`, callable only by the locker's collector, pays the locker's `feeRecipient` with a zero-liquidity decrease and never touches principal.

## Verified on chain (2026-11-30, block ~13,494,537)

| | Address | Check |
|---|---|---|
| PoolManager | `0xE2e1…23F1` | `PositionManager.poolManager()` |
| PositionManager | `0x1d1C…E518` | name "Uniswap v4 Positions NFT", 228,603 positions |
| Permit2 | `0x0000…8BA3` | `PositionManager.permit2()` |
| WHYPE | `0xbA87…5E81` | `PositionManager.WETH9()`, symbol WHYPE, listed as canonical in the Elysium docs |
| kHYPE / vkHYPE / kmHYPE | `0x2488…E9d0` / `0x119e…485E` / `0xa60a…aC96` | Kinetiq docs, symbols match on chain. Not enabled in V1: launches pair with HYPE (WHYPE) only |
| CREATE2 deployer | `0x4e59…956C` | code present |

## Test

```powershell
forge test   # 54 tests in 9 suites; most run on a pinned Elysium mainnet fork (block 13,494,537)
```

| Suite | What it proves |
|---|---|
| `LaunchE2E` | Whole-supply launches (no free tokens), exact fees in all 4 modes, the fee cap, distribution and pro-rata rewards, LP fee collection, removal and transfer attempts, atomicity, both token orderings, kHYPE quote |
| `PartialFill` (6) | Price-limited and over-reserve swaps: quote-specified modes revert with exactly `PartialFill`; the others charge exactly bps of the executed quote. Fuzz with 256 runs over mode, size and limit |
| `UniversalRouter` (3) | The real Elysium **UR 2.2.0** `0x1B34…3C1a` and **UR 2.1.2** `0xA13f…4b45` through real Permit2, all 4 modes. Output equals the real **V4Quoter** `0x379F…14f5` to the wei. `amountOutMinimum` sees the hook fee. Over-reserve exact-out reverts. The router keeps nothing |
| `Security` (9) | Sandwich around `distribute` earns nothing; no reward pot; exclusions; random-trading conservation fuzz with 48 runs; EIP-712 permit/permitForAll; approve, subscribe and burn; maxed PoolManager protocol fee; stray NFTs; no DELEGATECALL/CALLCODE/SELFDESTRUCT opcodes |
| `Unit` (8) | Offline reward math (conservation fuzz, holding time, self-transfers, eligibility threshold) and vesting fuzz |
| `AuditFixes` (5) | Regression tests for audit findings M-01, L-01, L-02; each fails on the code before the fix |
| `DeployChecks` (7) | Every pre- and post-deployment gate passes a correct plan and stops a bad one with its message |
| `SwapGas` (1) | Swap gas through Universal Router 2.2.0 versus a plain v4 pool |

Nothing is broadcast. The fork runs locally from public RPC state.

## Permanent LP: why principal cannot leave

- **The locker has exactly two entry points that reach the PositionManager:** `register` (factory-only, once per id) and `collectFees` (collector-only: a `DECREASE_LIQUIDITY(0)` + `TAKE_PAIR` action list per registered position, paid to the fee recipient). The owner can only replace the collector and the recipient.
  - There is no withdraw, transfer, approve or setApprovalForAll.
  - It has no `isValidSignature`, so no EIP-712 permit can ever authorize a spender.
  - It has no `onERC721Received`.
  - It has no owner and no upgrade path.
- **PositionManager gating:** transfers, decrease and burn require the owner (the locker) or its approval, and none can exist. Subscribing to the position requires approval too.
- **Hook:** no liquidity callbacks, so it cannot take a cut of principal or block collection.
- **PoolManager owner:** it can only set a protocol fee (max 0.1% per swap). That is tested at the maximum: principal and collection are unaffected.
- **Opcode scan:** none of our five contracts contains DELEGATECALL, CALLCODE or SELFDESTRUCT.

## Deploy

Not deployed anywhere. The mainnet procedure, with pre-deployment checks, verification, smoke tests, rollback limits and the GO/NO-GO checklist, is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md):

```powershell
$env:OWNER="0x<multisig>"; forge script script/Deploy.s.sol --rpc-url elysium --sender <deployer>   # dry run, sends nothing
```

Broadcasting refuses unless `MOPSY_DEPLOY_APPROVED=99901` and the reviewed `EXPECTED_DEPLOYER`, `EXPECTED_HOOK` and `EXPECTED_FACTORY` match the plan. `script/Verify.s.sol` checks a live deployment's bytecode, wiring and ownership read-only.

## Limitations and blockers

1. **xStocks: blocker.** No xStocks deployment on Elysium was found: xstocks.fi doesn't list Elysium among its chains. The factory supports them through `setQuoteAsset` once real addresses exist. Verify the issuer contract before adding one.
2. **Quote-asset trust.** V1 launches pair with HYPE only, so WHYPE is the one quote asset enabled at deployment. It is upgradeable (an EIP-1967 proxy controlled by `0xce4C…42b9`), as are kHYPE, vkHYPE and kmHYPE (beacon proxies, same authority) should they be enabled later. If an issuer upgrade added transfer fees or blocklists, `distribute`, swaps or claims for that quote could fail. LP principal stays locked either way, but it could become unusable. This is why quote assets are allowlisted.
3. **Partial fills on quote-specified swaps revert** rather than refund. Refunding inside v4 would need the hook to pay the router mid-swap, which strands funds in routers. Universal Router single swaps use no price limit, so this only triggers when pool reserves run out. The router then reverts with `PartialFill`, and the frontend should show that.
4. **No anti-snipe.** Trading opens in the launch transaction, so bots can buy in the next block.
5. **Holder rewards, remaining risks:**
   - Contracts that hold the token earn like any holder: third-party v2 pairs, lending markets, multisigs. A contract that cannot call `claimRewards` leaves its share unclaimed forever; it is not redistributed.
   - A sandwich around a whale trade earns nothing from that trade's holder fee unless the attacker keeps holding while it streams (an hour), at their own price risk and with fees both ways.
   - Holder rewards cost about 28,000 extra gas per swap, and launches without rewards skip the reward bookkeeping (`SwapGas`).
   - `claimRewards` cannot pull pending funds when called inside another PoolManager unlock; it reverts there and works as a normal transaction.
   - Per-swap rounding dust (under 1 wei per swap) stays in the token contract.
6. **Router coverage:** single-pool swaps through both live Universal Routers are tested on a fork. Native-HYPE buys and sells (the router's WRAP_ETH and UNWRAP_WETH commands) are tested on both routers. Multi-hop paths and real wallets (no broadcast allowed) are not tested.
7. **The PoolManager owner** `0xA9aE…Da8D` can turn on a protocol fee of up to 0.1% on these pools. It cannot touch principal.
8. **No audit.** It still needs an external review before any real funds are involved.
