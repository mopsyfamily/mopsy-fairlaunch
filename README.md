<p align="center">
  <a href="https://mopsy.family"><img src="docs/assets/mopsy-banner.png" width="100%" alt="MOPSY: fair launches on Elysium, liquidity locked for good"></a>
</p>

<p align="center">
  <a href="https://mopsy.family"><b>mopsy.family</b></a>
  &nbsp;·&nbsp;
  <a href="https://x.com/mopsyfamily">X</a>
  &nbsp;·&nbsp;
  <a href="https://t.me/mopsyfamily">Telegram</a>
  &nbsp;·&nbsp;
  <a href="#contracts-on-elysium">Contracts</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/mopsyfamily/mopsy-docs">Docs</a>
  &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <a href="https://github.com/mopsyfamily/mopsy-fairlaunch/actions/workflows/test.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/mopsyfamily/mopsy-fairlaunch/test.yml?branch=main&style=flat-square&label=CI&labelColor=111113&color=3b3f46"></a>
  <img alt="Elysium chain 99901" src="https://img.shields.io/badge/Elysium-chain%2099901-3b3f46?style=flat-square&labelColor=111113">
  <img alt="Uniswap v4 hooks" src="https://img.shields.io/badge/Uniswap-v4%20hooks-3b3f46?style=flat-square&labelColor=111113">
  <img alt="Solidity 0.8.26" src="https://img.shields.io/badge/Solidity-0.8.26-3b3f46?style=flat-square&labelColor=111113">
</p>

MOPSY is a token launchpad on Elysium (chain 99901). A launch is one transaction: it deploys a fixed-supply token and
puts the supply into a Uniswap v4 pool, or onto a bonding curve that graduates into one. Pool liquidity is locked
permanently. Nobody, MOPSY included, can withdraw it.

The contracts have no proxies and no upgrade path. Trading, liquidity and locks can't be paused; the only pause
switch holds social-fee claims (see [SECURITY.md](SECURITY.md)). Each launch's rules are written on chain when it is
created and can't be changed afterwards.

## Contents

- [Launch modes](#launch-modes)
- [How a launch works](#how-a-launch-works)
- [Fees](#fees)
- [Permanent liquidity](#permanent-liquidity)
- [Creator buy and token locks](#creator-buy-and-token-locks)
- [Holder rewards](#holder-rewards)
- [Social fee recipients](#social-fee-recipients)
- [Contracts on Elysium](#contracts-on-elysium)
- [Ecosystem](#ecosystem)
- [Repository](#repository)
- [Build and test](#build-and-test)
- [Security](#security)

## Launch modes

| | **Direct** | **Bonding curve** |
|---|---|---|
| Where trading starts | A Uniswap v4 pool, opened in the launch transaction | A constant-product curve held by the `BondingCurve` contract |
| Supply | Fixed at launch, all of it in the pool | 1,000,000,000 tokens, all of them on the curve |
| Opening price | Set at launch | A $3,000 starting market cap, priced in HYPE from a validated HYPE/USD reference |
| Moves to Uniswap v4 | Already there | At graduation: 16.67× the starting market cap (about $50,000 at launch prices), after 80.32% of supply is sold |
| Liquidity | Locked permanently at launch | The remaining 19.68% of supply and the HYPE raised open the pool at the curve's last price, then lock permanently |
| Fees | The creator's buy and sell tiers | The same tiers, on the curve and after graduation |

The bonding curve is fixed in HYPE when it opens, so the USD value of the graduation point moves with the HYPE price.
The pool opens at exactly the curve's final price, so there is no price jump to arbitrage at graduation.

## How a launch works

```mermaid
flowchart LR
    C([Creator]) -->|launch tx| F[FairLaunchFactory]
    F --> T[LaunchToken<br/>fixed supply]
    F -->|Direct| P[(Uniswap v4 pool<br/>+ FairLaunchHook)]
    F -->|Bonding| B[BondingCurve]
    B -->|graduation| P
    P --> L[ProtocolLPLocker<br/>locked forever]
    F -.->|optional creator buy| V[VestingVault<br/>time lock]
```

Everything shown happens in the launch transaction, except graduation. That happens in the buy that reaches it, and
if it fails there, anyone can finish it with `BondingCurve.graduate`.

## Fees

Two fees apply to each trade:

| Fee | Rate | Paid in | Goes to |
|---|---|---|---|
| **Trading fee** | The creator's tier, set separately for buys and sells: 1%, 2%, 3% or 5% | WHYPE | 0.4% to the MOPSY treasury; the rest is the creator side, split as below |
| **Pool fee** | 1% (Uniswap v4 LP fee) | HYPE on buys, launch tokens on sells | The locked LP position, collected as protocol revenue |

The creator side of the trading fee (0.6%, 1.6%, 2.6% or 4.6%) goes to one destination, or to two in any split. It is
fixed at launch:

```mermaid
flowchart LR
    S[Trade] --> H[FairLaunchHook]
    H -->|0.4%| PT[Protocol treasury]
    H -->|creator side| D{Split fixed at launch}
    D --> W[Creator wallet]
    D --> R[Holder rewards]
    D --> X[Recipient wallet<br/>or social account]
```

Fees are taken only on amounts that actually trade, and always in the quote asset. Full rules:
[docs/FEES.md](docs/FEES.md).

## Permanent liquidity

Each launch's liquidity is one Uniswap v4 position owned by `ProtocolLPLocker`, and there is no way to take it out:

- **No exit functions:** the locker has no withdraw, transfer, approve or unlock function, and no upgrade path.
- **No permits:** it has no `isValidSignature`, so no permit can act for it, and no `onERC721Received`.
- **Two actions only:** the factory registers a position once, and the collector collects the 1% pool fee with a
  zero-liquidity decrease. Principal never moves.
- **Owner's powers:** the Owner Safe can replace the collector and the fee recipient. Nothing else.

Details: [docs/V2.md](docs/V2.md).

## Creator buy and token locks

- **Creator buy:** a creator can buy in the launch transaction, in either mode, at the same price and fees as any
  buyer. The buy is capped at 10% of supply.
- **Locks:** any share of that buy can be locked in `VestingVault` for 1 day to 4 years. Nothing unlocks before the
  end date, and everything unlocks at it.
- **Beneficiary:** the wallet that sent the launch. Locks are write-once, and nobody can shorten or redirect them.
- **In the app:** Portfolio → My locks shows each lock's countdown and unlocks it once it expires.
- **Locker:** the standalone `TokenLocker` locks or vests any ERC-20, MOPSY tokens included, before or after a
  launch: a token lock, or linear vesting with an optional cliff, to any beneficiary, for up to 4 years. Each lock is
  its own contract and keeps earning holder rewards for its beneficiary. No owner, no fees. Review, gas and
  deployment: [docs/TOKEN-LOCKER.md](docs/TOKEN-LOCKER.md).

Details: [docs/CREATOR-BUY.md](docs/CREATOR-BUY.md).

## Holder rewards

A creator can send part or all of their fee side to holders:

- **Streaming:** each fee is streamed over the next hour, pro rata to balance and time held. Tokens held for a moment,
  such as flash-borrowed ones, earn nothing.
- **Excluded:** pool reserves, locked tokens and protocol contracts.
- **Claiming:** holders call `claimRewards()` on the token. An optional keeper can also pay out automatically.

Details: [docs/REWARDS.md](docs/REWARDS.md).

## Social fee recipients

Instead of a wallet, a creator can name a GitHub account as the fee recipient. The share builds up in
`SocialFeeVault` until the account's owner signs in on mopsy.family and claims to a wallet of their choice.
The contracts also accept X accounts; X sign-in on the site isn't enabled yet.

Details: [docs/V2.md](docs/V2.md).

## Contracts on Elysium

All MOPSY contracts are source-verified on the [Elysium explorer](https://elysium.kinetiq.xyz).

| Contract | Address |
|---|---|
| FairLaunchFactory | [`0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF`](https://elysium.kinetiq.xyz/address/0xfB8DE533F6cc442803ff9C37187fc03cB15e07FF) |
| FairLaunchHook | [`0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc`](https://elysium.kinetiq.xyz/address/0x957ce558D0A73CfbbDF928f1f75EFA45b303a0Cc) |
| BondingCurve | [`0x82Dfaf0230C7519cC3E956A77B1E43a252F35Af6`](https://elysium.kinetiq.xyz/address/0x82Dfaf0230C7519cC3E956A77B1E43a252F35Af6) |
| ProtocolLPLocker | [`0x7f2a563Cfc263EFC5e8dF416F4782544E5445231`](https://elysium.kinetiq.xyz/address/0x7f2a563Cfc263EFC5e8dF416F4782544E5445231) |
| VestingVault | [`0x8B13421b6312C43Ba018fddFc3f0e779CA5Fc751`](https://elysium.kinetiq.xyz/address/0x8B13421b6312C43Ba018fddFc3f0e779CA5Fc751) |
| SocialFeeVault | [`0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7`](https://elysium.kinetiq.xyz/address/0x501DF02868F7264c6f7Bd15c3BDBdd3ed64dB7F7) |
| ProtocolFeeVault | [`0x2c354090d175b35871d32545E629306D95240E7b`](https://elysium.kinetiq.xyz/address/0x2c354090d175b35871d32545E629306D95240E7b) |
| TokenLocker | [`0x4189914ddb43e4C8377742aBF400ff7F2818C321`](https://elysium.kinetiq.xyz/address/0x4189914ddb43e4C8377742aBF400ff7F2818C321) |
| TokenLock (implementation) | [`0xBfCF095aad821AFdD390a245e1da07a6E034211C`](https://elysium.kinetiq.xyz/address/0xBfCF095aad821AFdD390a245e1da07a6E034211C) |

The full deployment record, with roles and code hashes, is in
[deployments/99901-v2.json](deployments/99901-v2.json); the locker's is in
[deployments/99901-token-locker.json](deployments/99901-token-locker.json). `script/Verify.s.sol` checks a live deployment's bytecode,
wiring and ownership without sending anything.

MOPSY builds on Uniswap v4 as deployed on Elysium: PoolManager `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1`,
PositionManager `0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518`, Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`.
The quote asset is WHYPE, `0xbA876237B0F021A6c6D852d6c26E107997cC5E81`.

## Ecosystem

| Repository | |
|---|---|
| **mopsy-fairlaunch** | This repository: the contracts, the mopsy.family app and the keeper |
| [mopsy-docs](https://github.com/mopsyfamily/mopsy-docs) | Documentation for creators, traders and developers, with every stated figure checked on chain |
| [mopsy-sdk](https://github.com/mopsyfamily/mopsy-sdk) | TypeScript SDK on viem: discovery, launches, quotes, transactions, bonding progress and token locks |
| [mopsy-indexer](https://github.com/mopsyfamily/mopsy-indexer) | Event indexer: launches, trades, graduations, locks and releases in SQLite, with a JSON API |
| [mopsy-integrations](https://github.com/mopsyfamily/mopsy-integrations) | Verified ABIs, addresses and event topics, with guides for trackers, aggregators, bots and wallets |

## Repository

| Path | Contents |
|---|---|
| [`src/`](src) | Solidity contracts (Foundry) |
| [`test/`](test) | Foundry tests: unit, fuzz, invariant, and integration tests on a pinned Elysium mainnet fork |
| [`script/`](script) | Deployment with pre- and post-deployment checks, and read-only verification |
| [`web/`](web) | The mopsy.family app: Next.js 16, TypeScript, Tailwind CSS 4, wagmi 3 and viem 2 |
| [`web/keeper/`](web/keeper), [`ops/keeper/`](ops/keeper) | The optional payout keeper and its systemd service |
| [`deployments/`](deployments) | Deployment records |
| [`docs/`](docs) | Design notes, fee and reward rules, runbooks and review records |

## Build and test

```sh
git clone --recursive https://github.com/mopsyfamily/mopsy-fairlaunch.git
cd mopsy-fairlaunch
forge test                                   # contracts; most suites run on a pinned Elysium fork

cd web && npm ci && npm run lint && npm run build
```

CI runs the contract suite, the web lint, type check, build and dependency audit, and a secret scan on every push and
pull request. Nothing in the test suites broadcasts a transaction.

## Security

MOPSY's contracts have had internal reviews and extensive testing, but **no external audit**. Launch tokens are
volatile and can lose all of their value. Read [SECURITY.md](SECURITY.md) for the known risks and how to report a
vulnerability.

MOPSY is non-custodial software. Nothing here is investment advice. HYPE and HYPERLIQUID are trademarks of Hyper
Foundation; MOPSY is not affiliated with or endorsed by Hyper Foundation.
