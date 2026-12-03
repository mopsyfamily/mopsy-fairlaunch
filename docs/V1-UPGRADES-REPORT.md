# V1 upgrades: audit-ready report

Branch `feat/v1-upgrades`, built on PR #12's head `14548da`. PR #12 contains PR #7 (streamed holder rewards), the
F-01 fix and current `main`. Nothing has been merged, deployed or broadcast. PR #7 and PR #12 are unchanged.

## Decisions taken

| Decision | Choice | Why |
|---|---|---|
| Keeper gas | MOPSY ops keeper wallet, off-chain, no on-chain reimbursement | no new contract or gas-price attack surface; the key can only pay gas |
| Image storage | IPFS via Pinata; the CID is recorded in the launch transaction | content-addressed: the CID is the integrity proof |
| Revenue share math | holders and share are both % of the creator side, side by side (≤ 100% together); the fee recipient keeps the remainder | simple, and every wei is conserved |
| Treasury | an immutable Safe behind an immutable `ProtocolFeeVault` | review of PR #12: a timelocked rotation controlled by the treasury itself doesn't help if the treasury is compromised |
| Quote assets | WHYPE only | protocol revenue is WHYPE-only; kHYPE is liquid but would need a fee path in kHYPE; vkHYPE, kmHYPE and xStocks are not usable or not deployed ([QUOTE-ASSETS.md](QUOTE-ASSETS.md)) |
| HYPE/USD | Hyperliquid spot `@107` plus CoinGecko, server-side, must agree within 2% | two independent sources; the contracts never see the price |

## What changed, by phase

1. **ProtocolFeeVault** (`src/ProtocolFeeVault.sol`, new). The hook's `sweepProtocol` pays the vault, and anyone can
   `forward()` it to the immutable treasury. There is no owner and no other destination. It keeps public totals
   (`totalForwarded`, `totalReceived`, `Forwarded` events). The deploy order is now vault, hook, factory.
2. **Revenue share** (factory and hook). `LaunchParams` and `Launch` gain `shareRecipient` and `shareBps`. The hook
   accrues the share in `pendingShareFees` only for launches that have one, and `distribute` pays fee recipient, share
   recipient and holders, each exactly.
3. **Automatic holder payouts** (`LaunchToken.payout`) plus `web/scripts/keeper.mjs`. Anyone may push each listed
   holder's own accrued WHYPE to that holder, using the same accounting as `claimRewards`. A failed transfer is rolled
   back and reported. Repeats and dust are skipped. Streaming is unchanged.
4. **Wizard and app.** New fields: description, IPFS image or GIF, USD presets with a graduation milestone, and
   revenue share. New routes: `/api/upload` (Pinata) and `/api/hype-usd`. The token page shows image, description,
   graduation progress and the revenue share.
5. **Quote-asset record and docs:** `QUOTE-ASSETS.md`, `KEEPER.md`, `FEES.md`, `DEPLOYMENT.md`.

## Invariants (tested)

- **Conservation per fee-paying swap:**
  - `fee = protocol + holders + share + recipient`, exactly, over every tier, swap mode, holder share and revenue
    share (fuzz);
  - protocol = `fee × 40 / tier`, which is 0.4% of the gross quote, independent of creator settings.
- **Solvency:** the hook's WHYPE claim balance equals `Σ pendingFees + pendingProtocol`, across random swaps,
  distributions, claims, payouts, sweeps and time (stateful invariant over two pools, one with a revenue share).
- **Treasury:** receives exactly every protocol wei charged, less what is still pending. Only the PoolManager can
  reach `unlockCallback`. Sweeps can't be nested. Donations can't inflate or block a payout.
- **Payouts:**
  - paid to the holder only;
  - never twice (payout, then claim, then payout again);
  - excluded addresses are never paid;
  - tokens just bought earn nothing from earlier fees;
  - a failing transfer leaves that holder's entitlement intact while the rest of the batch is paid.
- **Gas stability:** a swap costs the same before and after a sweep or a distribute (the 1 wei kept per bucket).

## Results (local, at `feat/v1-upgrades` head)

| Suite | Result |
|---|---|
| Foundry (pinned fork block) | 108/108 |
| New suites on current mainnet state (`FORK_LATEST`) | 25/25 |
| Browser E2E on a fork with these contracts | 51 passed, 5 skipped by design |
| Pre-launch build E2E | 4/4 |
| Unit (node) | 26/26 |
| Types, lint, `forge fmt`, `npm audit` | clean, 0 vulnerabilities |
| `Deploy.s.sol` simulation on the fork | vault, hook and factory addresses predicted; post-deploy checks pass; nothing broadcast |

**Gas (Universal Router, repeat swaps, compared with PR #12):**
- Swaps are unchanged without a revenue share. A share adds one storage write only for launches that have one.
- Batch payouts: about 60K gas per holder the first time, about 25K after that.

**Contract sizes (runtime / initcode):**

| Contract | Runtime | Initcode |
|---|---|---|
| Factory | 17.7 KB | 23.5 KB |
| Hook | 8.6 KB | — |
| LaunchToken | 5.1 KB | — |
| Vault | 1.3 KB | — |

The factory's runtime has 6.9 KB of headroom under the 24 KB limit.

## Limitations and open items

- **Keeper hosting isn't set up.** The script exists and was tested on the fork; where it runs, and funding its
  wallet, is an operations task.
- **Holder discovery** rescans `Transfer` logs on each pass. A large launch needs an index.
- **Pinata isn't configured** (`PINATA_JWT`). Uploads stay off until it is, and are always off on the pre-launch site.
  `/api/upload` has size, type and same-origin checks but no rate limit; add one, or Vercel firewall rules, before
  enabling it.
- **Image integrity:** the app shows images through an HTTP gateway, which isn't verified in the browser. The CID on
  chain is the proof, and anyone can fetch and check it independently.
- **Graduation is display-only.** The milestone and the HYPE/USD price used are recorded in the launch metadata. On
  chain, nothing changes at graduation: no migration, no unlock.
- **Fee avoidance:** traders can still trade the token in a separate pool without the hook. This is inherent to the
  design.
- **Outside liquidity:** anyone can add liquidity to a MOPSY pool and earn part of the 1% LP fee. This was true
  before these changes.
- **Upgradeable WHYPE:** its issuer can upgrade it. A blacklist could block a payout to a holder; the holder keeps
  the amount. A freeze could block sweeps.

## External audit scope

**Contracts (one engagement), relative to `main`:**
- `FairLaunchHook`: fee tiers, protocol split, revenue share, packed pending balances with the kept wei,
  `sweepProtocol`, `distribute`.
- `LaunchToken`: PR #7 streaming, the F-01 pause fix, `payout`.
- `ProtocolFeeVault`.
- `FairLaunchFactory`: share parameters and validation.
- `DeployChecks` and the deploy scripts: vault wiring, treasury Safe gates.

**Focus areas:**
- rounding in exact-output fee gross-up;
- the four-way split and the kept-wei accounting;
- payout gas griefing and failure handling;
- stream behaviour under heavy trading;
- the immutability of every destination;
- interaction with the WHYPE proxy.

**Off-chain, for review:**
- the keeper script, since it touches funds only through permissionless calls;
- `/api/upload` abuse limits;
- `/api/hype-usd` validation;
- metadata re-validation when decoding launch data.
