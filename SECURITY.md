# Security

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
[Report a vulnerability](https://github.com/mopsyfamily/mopsy-fairlaunch/security/advisories/new). Don't open a
public issue or post details publicly. Include the affected contract or page, the steps to reproduce it, and the
impact you expect.

In scope: the contracts in [`src/`](src) as deployed on Elysium (see the [README](README.md#contracts-on-elysium)),
the mopsy.family app in [`web/`](web), and the payout keeper.

## Audit status

**MOPSY has not had an external audit.** The contracts have had:

- internal security and economic reviews: [docs/FINAL-SECURITY-REVIEW.md](docs/FINAL-SECURITY-REVIEW.md), with
  regression tests for its fixes;
- static analysis: [docs/audit/STATIC-ANALYSIS.md](docs/audit/STATIC-ANALYSIS.md);
- unit, fuzz, invariant and fork tests against the real Uniswap v4 deployment on Elysium.

None of these replaces an external audit. Use MOPSY at your own risk. Launch tokens are volatile and can lose all of
their value.

## Who can change what

MOPSY's contracts have no proxies and no upgrade path. Each launch's tokens, pool, fees, split and locks are fixed
when it's created. The Owner Safe (a multisig) can only:

- enable or disable quote assets for **future** launches;
- set the bonding-curve starting market cap reference for **future** bonding launches;
- replace the LP fee collector and the LP fee recipient (`ProtocolLPLocker`);
- propose a new social-fee attester, which takes effect after 48 hours and can be cancelled by a separate guardian
  Safe;
- pause social-fee claims. The guardian can pause them too, and only the guardian can resume them.

No role can move LP principal, launch tokens, locked tokens or holder rewards.

## Known risks and limitations

1. **Quote asset.** Launches trade against WHYPE, which is an upgradeable proxy controlled by its issuer
   (`0xce4Ceced412aA9359840C7D52bbD99827a5d42b9`). If an upgrade added transfer fees or blocklists, swaps, fee payouts
   or claims could fail. LP principal would stay locked but could become unusable. That's why quote assets are
   allowlisted. See [docs/REWARDS.md](docs/REWARDS.md#upgradeable-quote-assets).
2. **Bonding reference.** A bonding launch's starting market cap comes from a reference the Owner Safe keeps at
   $3,000 using a validated HYPE/USD price. If the reference is more than 7 days old, new bonding launches are
   refused until it is renewed. Each curve is fixed in HYPE when it opens, so its graduation point in USD moves with
   the HYPE price.
3. **Social fee claims.** Whoever controls the attester key can authorize a claim for any social account. To limit
   the damage, claims are capped per 24-hour window, attester changes are delayed 48 hours, and claims can be paused.
   A stolen attester key could still take up to one window's budget before a pause. A compromised GitHub or X account
   can claim that account's fees.
4. **No anti-snipe.** Trading opens in the launch transaction, so bots can buy in the next block.
5. **Partial fills revert.** When the quote is the amount the trader specifies, a swap that the pool can't fill
   completely reverts with `PartialFill` instead of refunding. This only happens when pool reserves run out.
6. **Holder rewards:**
   - Contracts that hold a token earn like any holder. A contract that can't call `claimRewards` leaves its share
     unclaimed; it isn't redistributed.
   - Rewards stream over an hour, so a trader who buys around a large trade earns from it only by holding through
     the stream, at their own price risk and with fees both ways.
   - `claimRewards` reverts when called inside another PoolManager unlock; it works as a normal transaction.
   - Rounding dust of under 1 wei per swap stays in the token contract.
7. **Uniswap protocol fee.** The PoolManager owner can turn on Uniswap's protocol fee of up to 0.1% per swap on these
   pools. It is off today. It can't touch principal.
8. **Router coverage.** Single-pool swaps through both live Universal Routers, including native HYPE buys and sells,
   are tested on a mainnet fork. Multi-hop routes are not.
9. **Payout keeper.** The optional keeper only pays gas from its own wallet. It never holds protocol, creator or
   holder funds; if it stops, everything stays claimable on chain.
