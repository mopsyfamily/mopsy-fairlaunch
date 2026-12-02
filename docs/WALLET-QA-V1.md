# Real-wallet QA: V1 additions

Extends [WALLET-QA.md](WALLET-QA.md) (connect, network, launch, trade, claim, release) with everything PR #12–#14 add.
Run it twice:
1. **Local fork:** real MetaMask or Rabby pointed at `http://127.0.0.1:8545`, using anvil accounts imported by their
   public test keys. No real funds.
2. **Mainnet**, after deployment and approval: real wallets, small amounts.

On mainnet, rows marked **Safe** need the treasury Safe signers, and rows marked **Keeper** need the keeper activated.

For each row, record: wallet and version, browser, pass or fail, the transaction hash, and a screenshot of any
confirm screen.

## A. Launch wizard

| # | Do | Expect |
|---|---|---|
| A1 | Create: name, ticker, a 3-line description, a 500 KB PNG | The upload shows "On IPFS: …"; Continue works |
| A2 | Upload a 2 MB GIF, then a `.svg`, then a text file renamed `.png` | Each is refused with a clear message; nothing is pinned (check Pinata **Files**) |
| A3 | Pool step: **Starter**, **Standard**, **Premium**, **Custom** | Presets show the confirmed HYPE price ("Hyperliquid and CoinGecko agree"). The FDV in HYPE equals the USD amount ÷ price. The graduation panel shows the milestone FDV and, separately, the much smaller HYPE in the pool. Custom takes HYPE |
| A4 | Fees: buy 2%, sell 3%; uncheck Creator wallet, check Holder rewards and Recipient wallet (a second wallet you control), split 70/30 | The breakdown shows 0.4% protocol, holder rewards 1.12% / 1.82%, recipient wallet 0.48% / 0.78%, no creator-wallet row, the 1% pool fee, and "Trader pays in total ≈ 2.98% / ≈ 3.97%" |
| A5 | With two destinations checked, try the third; set the split to 0 and 100; enter the creator wallet as the recipient wallet | The third is disabled; 0/100 show one destination at 100%; "Must differ from the creator wallet." |
| A5a | Each single destination at 100%, and Creator wallet + Holder rewards at 50/50 | The breakdown and the review step's "Your share goes to" match; the launch record on the token page shows the same split |
| A5b | **Your launch buy:** 0.5 HYPE, lock 50% for 30 days | Shows tokens (simulated), % of supply, fees, HYPE required, the slippage guard, and the lock ("earns no holder rewards while locked") |
| A5c | Enter more HYPE than the 10% cap allows, then more than the wallet holds | Each is refused with the maximum shown |
| A6 | Review, then **Launch on Elysium**; read the wallet's confirm screen | One transaction to the factory, carrying the buy's HYPE as value; the gas limit is the app's estimate + 25% + 25,000 |
| A6b | After launch: wallet and token page | You hold the unlocked half; the token page shows "The creator's launch buy" with **Release locked tokens** disabled until expiry |
| A7 | Token page | Image shown with the tooltip "Verified against the hash recorded at launch"; description; graduation progress; the fee split and recipient wallet in the record |
| A8 | Reload the wizard mid-way | The draft restores (including image, preset, share) |
| A9 | Phone (375 px) through every step | No sideways scrolling; buttons at least 44 px tall |

## B. Fees, vault and treasury

| # | Do | Expect |
|---|---|---|
| B1 | From another wallet, buy 1 HYPE, then sell half | Trade box shows the MOPSY fee "incl. 0.4% protocol", the pool fee, and the total |
| B2 | Token page → **Send trading fees** (any wallet) | Creator wallet and recipient wallet receive WHYPE (each only if in the route); the button greys out afterwards (only the kept 1 wei is left) |
| B3 | Call `sweepProtocol()` on the hook from any wallet (explorer **Write**) | `ProtocolFeesSwept`; the vault's WHYPE balance rises by it |
| B4 | Call `forward()` on the ProtocolFeeVault from any wallet | WHYPE arrives at the treasury Safe; `totalForwarded(WHYPE)` rises by the same amount |
| B5 | **Safe:** in the treasury Safe, the incoming WHYPE is visible; send a tiny amount out with the Safe threshold | Only the Safe signers can move it; the vault has no other path |
| B6 | Check fee conservation for B1 from the explorer | For each `FeeTaken`, `protocolFee = amount × 40 / tier` |

## C. Automatic holder payouts

| # | Do | Expect |
|---|---|---|
| C1 | Three wallets buy; one sends tokens to a fresh address that never signs | All four hold |
| C2 | Wait over an hour (the stream), then run the keeper: `node scripts/keeper.mjs` (dry run) | The plan lists the four holders with amounts |
| C3 | **Keeper:** `--send` on the fork (mainnet only after activation) | All four, including the fresh address, receive WHYPE without signing; Portfolio shows nothing left to claim |
| C4 | Run the keeper again at once | No payout transactions |
| C5 | Claim manually in Portfolio after a payout | Nothing to claim, no double payment |
| C6 | Buy just before a keeper pass | The new buyer gets nothing from earlier fees (time-weighted) |
| C7 | **Keeper:** stop it mid-pass (`keeperctl.sh stop`), start it again | The remaining holders are paid once; `status.json` shows `lastSuccess` |
| C8 | Drain the gas wallet below `KEEPER_MIN_BALANCE` | Critical alert on the webhook; nothing sent until topped up |

## D. Unchanged guarantees (spot checks)

| # | Do | Expect |
|---|---|---|
| D1 | Token page → **Collect LP fees** | LP fees go to the creator wallet; liquidity unchanged ("intact") |
| D2 | Try to transfer the LP NFT out of the locker (explorer) | Reverts |
| D3 | A launch with a locked creator buy, after expiry | **Release locked tokens** works once; the tokens arrive in the creator wallet |

## E. Full lifecycle (small amounts; mirrors `web/e2e/lifecycle.spec.ts`)

Use three wallets: **C** (creator), **H** (holder) and **T** (trader). On mainnet, the launch is permanent: name it
as a test.

| # | Do | Expect |
|---|---|---|
| E1 | C: Create → Starter preset → fees 2% / 2% → Creator wallet + Holder rewards, 50/50 → launch buy 0.05 HYPE, lock 50% for 1 day → Launch | One wallet confirmation; the token page shows "The creator's launch buy", the lock, and "Graduation x% of the $50,000 FDV milestone" |
| E2 | H buys 0.05 HYPE; T buys 0.05 HYPE, then sells half | Each confirms once; prices move; the trade box shows the fee incl. 0.4% protocol |
| E3 | Wait over an hour, then anyone: **Send trading fees** | C (creator wallet) receives WHYPE; the button greys out |
| E4 | Keeper pass (or each holder claims in Portfolio) | H, T and C receive their holder rewards in WHYPE; the lock vault receives nothing; Portfolio shows nothing left |
| E5 | After 1 day: C clicks **Release locked tokens** | The locked half arrives in C; the button disables |
| E6 | Graduation (fork only: it takes ~185 HYPE of buying from Starter) | The token page shows 100.0%; liquidity stays "intact" |
| E7 | Treasury: anyone calls `sweepProtocol()` then `forward()` (or the keeper does) | WHYPE arrives in the treasury Safe; `totalForwarded` rises by the same amount |
