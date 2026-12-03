# GO #3: real-wallet QA checklist

Row numbers refer to [WALLET-QA-V1.md](WALLET-QA-V1.md) (A–E) and [WALLET-QA.md](WALLET-QA.md) Part 1 (1–18).
For every row, record the wallet and its version, the browser, pass or fail, the transaction hash, and a screenshot
of the confirm screen.

Production stays in pre-launch mode for all of GO #3. Nothing here deploys, and the keeper stays off.

## Two local sites: never mix them

| | Fork QA | Mainnet QA |
|---|---|---|
| URL | `http://localhost:3211` | `http://localhost:3213` |
| Chain | local fork `http://127.0.0.1:8545` (chain 99901, worthless HYPE) | Elysium mainnet via `https://rpc.elysium.kinetiq.xyz` |
| Browser profile | **"MOPSY fork"**: only anvil test accounts, network "Elysium fork" | **"MOPSY mainnet"**: only the three QA wallets C, H and T |
| Factory | `0xbBc6…3C8B` (the real address, copied into the fork) | `0xbBc6…3C8B` |
| Image upload | scripted | off (no Pinata key locally; launch without an image) |

Both sites use chain ID 99901 and the same factory address. **The page does not decide where a transaction goes; the
wallet's selected network does.** A mainnet wallet on the fork site would sign real transactions based on fork
quotes. Keep the profiles separate, and before every confirm, check the safety rules below.

## Already covered by the automated fork run (2026-12-03)

The run used a fresh Elysium fork with the **real deployed factory** and a scripted wallet.
The browser suite had 60 passed, 0 failed, and 6 skipped on purpose: the 2 scale tests, which are opt-in, and the 4
pre-launch checks. The pre-launch checks were run separately against the pre-launch build and all 4 passed.

The run covered the contract and app behaviour of A3–A8, A5a–A5c, B1–B4, B6, C1–C7, D1–D3, E1–E7 (including
graduation at 100%) and the phone layouts. The rows below check only what a scripted wallet can't.

## Real-extension run on the fork (2026-12-03/04)

The run drove the real MetaMask 13.59.0 and Rabby 0.94.18 extensions with Playwright in an isolated Chromium
profile, with disposable accounts on the local fork. Every step was checked against receipts and on-chain state.

| Area | MetaMask | Rabby |
|---|---|---|
| EIP-6963 chooser lists both; connect; reject connect (rows 2, 3) | PASS | PASS |
| Session survives reload; disconnect sticks (rows 4, 12) | PASS | PASS |
| Add or switch network (row 6), incl. a switch made in the wallet | PASS (fork RPC offered, after fix 1) | n/a: Elysium is built in (see WALLET-QA) |
| Launch: reject, then approve; one tx to the factory with 1 HYPE; gas = estimate + 25% + 25k (rows 7, 8, 15) | PASS | PASS |
| Launch with links: calldata and gas not rewritten (row 14) | not run | PASS |
| First-time user, network added after connect (error 4100) | PASS after fix 2 (one extra "Connect" prompt) | n/a |
| Creator buy + 50% lock for 1 day; exact amounts; Release disabled (A5b, A6b, E1) | PASS | n/a |
| Wrap, Permit2 approvals, buy, sell (row 9, B1, E2) | PASS | PASS |
| Fee conservation: protocol = amount × 40 / tier (B6) | PASS | PASS |
| Send trading fees; creator paid; button greys out (B2, E3) | PASS | PASS |
| Holder rewards claimed in Portfolio, exact amount; lock vault earns 0 (row 11, E4, C5) | PASS | PASS |
| Keeper pays without signing, exact; rerun sends nothing (C2–C4) | PASS (paid to MetaMask) | PASS (paid to Rabby) |
| Protocol fees swept and forwarded to the Treasury Safe (B3, B4, E7) | PASS (by the keeper) | — |
| Release locked tokens after expiry, once, exact (E5, D3) | PASS | n/a |
| Collect LP fees; liquidity unchanged; position stays in the locker (D1) | PASS | — |
| Graduation to 100% through a real wallet; liquidity unchanged (E6) | PASS | PASS |
| No console errors or CSP violations on any route (row 13) | PASS | PASS |

Fixes made during the run (both have regression tests):
1. On a fork build, "Switch to Elysium" offered wallets the **mainnet** RPC. It now offers the fork; production still
   offers only the public RPC.
2. MetaMask 13 refused every send (4100) on a network added after connecting. The app now asks for account access
   again once and retries.

Also fixed: "for 1 days" now reads "for 1 day".

Not tested with the real extensions:
- Row 1: the unlock prompt, which needs a wallet password.
- Row 5: an account switch made inside the wallet.
- Row 10: an RPC outage. Stopping anvil would wipe the fork. The scripted test passes.
- Rows 16 and 18: reward-streaming edge cases. The scripted tests pass.
- Row 14 with MetaMask.
- Hardware wallets.
- Phones.

Rabby's pre-sign simulation runs on mainnet, so it reported "Simulation Failed" for every fork transaction. **Check
Rabby's simulation and its decoding of the new token on mainnet.**

## Part 1: MetaMask and Rabby on the fork ("MOPSY fork" profile, no real funds)

Setup:
1. Add the network "Elysium fork": RPC `http://127.0.0.1:8545`, chain 99901, symbol HYPE.
2. Import anvil test accounts #1 and #2 as described in WALLET-QA.md. Never send real funds to them.

Desktop MetaMask:
- [ ] WALLET-QA rows 1–9: unlock, connect or reject, reload, account switch, network switch, launch reject and
  approve, buy, sell.
- [ ] Rows 14–15: the launch confirm screen shows **one** transaction to the factory, with the HYPE value set. The gas
  limit is the app's estimate + 25% + 25,000, and the data is not rewritten.
- [ ] A5b, A6, A6b, A7 and E1: a launch buy of 0.5 HYPE with 50% locked for 30 days. The token page shows the lock,
  and **Release locked tokens** is disabled.
- [ ] B1 and E2 from account #2: buy, then sell half. Check the fee "incl. 0.4% protocol".
- [ ] B2: **Send trading fees**. Then row 11 and C5: **Claim** in Portfolio, after advancing the fork by one hour
  (WALLET-QA row 18 shows the `cast` commands).
- [ ] Rows 12–13: disconnect, reload, no CSP errors in the console.

Desktop Rabby:
- [ ] Repeat rows 1–9 and 14–15. Rabby may warn that chain 99901 belongs to mainnet; that is expected here.
- [ ] Note any risk warning Rabby's pre-sign simulation shows for the Permit2 approvals or the new token, and
  attach a screenshot.

Both wallets installed:
- [ ] Row 3: "Choose a wallet" lists both, and each one connects.

Hardware wallet (if one will be used):
- [ ] Launch with links: record whether it clear-signs or asks for blind signing.

Part 2 starts only after Part 1 passes in both wallets.

## Part 2: small-value mainnet QA (`http://localhost:3213`, "MOPSY mainnet" profile)

**Every transaction in this part needs your explicit approval first. The launch is permanent and public.**

### Test token

| Field | Value |
|---|---|
| Name | `MOPSY QA Test 1` |
| Ticker | `MQA1` |
| Description | `Test launch for MOPSY QA. Not an investment. Do not buy.` |
| Image, links | none |
| Pool | **Starter** preset, default supply |
| Fees | buy 2%, sell 2% |
| Your share | Creator wallet + Holder rewards, 50 / 50 |
| Launch buy | 0.05 HYPE, lock 50% for **1 day** (the minimum the factory allows) |

### Costs

Measured on the fork from the real contracts. Mainnet gas was about 0.50 gwei on 2026-12-03, and there is no
launch fee.

| Action | Wallet | Value | Gas used | Gas cost at 0.5 gwei |
|---|---|---|---|---|
| Launch with a 0.05 HYPE buy and lock (E1) | C | 0.05 HYPE | ~2.76M | ~0.0014 HYPE |
| Buy (E2): one Universal Router transaction | H, T | 0.05 HYPE each | ~0.26–0.31M | ~0.00015 HYPE |
| Sell (E2): token approve + Permit2 approve (first time only) + swap | T | none | ~0.05M + 0.05M + 0.26M | ~0.00018 HYPE |
| Send trading fees (E3) | any | none | ~0.10–0.15M | ~0.00007 HYPE |
| Claim rewards (E4) | H, T, C | none | ~0.18M | ~0.00009 HYPE each |
| Release locked tokens (E5) | C | none | ~0.07M | ~0.00003 HYPE |
| Collect LP fees (D1) | any | none | ~0.20M | ~0.0001 HYPE |
| `sweepProtocol()` and `forward()` (E7) | any | none | ~0.09M + ~0.08M | ~0.00009 HYPE |

Funding: you fund the wallets yourself.
- **C:** 0.06 HYPE, H 0.06, T 0.06; 0.18 HYPE in total.
- **Gas headroom:** the launch's gas limit (estimate + 25%) at the wallet's maximum fee reserves about 0.0035 HYPE.
  0.06 covers that with room to spare.
- **What is spent for good:** about 0.002 HYPE of gas in total, plus trading fees. The buys turn into MQA1 tokens and
  can be sold back, less the fees and any price moves.

### Safety checks before every confirm

- [ ] The address bar shows `http://localhost:3213`, never 3211.
- [ ] The wallet network is Elysium mainnet with the **public** RPC `https://rpc.elysium.kinetiq.xyz`, not the
  fork and not the Alchemy endpoint.
- [ ] The confirm screen's recipient is one of the following, and nothing else:

  | Action | Recipient |
  |---|---|
  | Launch | factory `0xbBc63EC1fd469FFa18551B68Ce5B876297013C8B` |
  | Trades | Universal Router `0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a` |
  | Approvals | Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3`, or the MQA1 token |
  | Fees | hook `0x438FbA355c589619391D17d5d32E2Dc54b93A0Cc` |
  | Forward | fee vault `0x2c354090d175b35871d32545E629306D95240E7b` |
  | Collect | LP locker `0xBD6Cfe977F3C39d9Ef8035498f04089D246e454f` |
  | Release | vesting vault `0x45d25D736F040b41bbc7b0564623aC951998B0e2` |
- [ ] The value is 0.05 HYPE for the launch and the buys, and 0 for everything else.
- [ ] The gas limit is unchanged from what the app suggested.
- [ ] Stop at the first unexpected prompt, warning or failure, and record it.

### Steps (MetaMask for C, Rabby for H and T)

- [ ] E1: C launches with the parameters above. Expect one confirmation, with the lock and "Graduation x% of the
  $50,000 FDV milestone" shown.
- [ ] E2: H buys 0.05 HYPE; T buys 0.05 HYPE, then sells half.
- [ ] E3 and B2: after an hour, **Send trading fees**; C receives WHYPE.
- [ ] E4: without a keeper, H, T and C each **claim** in Portfolio. The lock vault receives nothing.
- [ ] E5 and D3: after one day, C clicks **Release locked tokens**. It works once.
- [ ] D1: **Collect LP fees**; liquidity shows "intact".
- [ ] E7, B3 and B4: anyone calls `sweepProtocol()` on the hook, then `forward()` on the vault from the explorer;
  WHYPE arrives in the Treasury Safe.
- [ ] B5 (separate approval; moves treasury funds): the Treasury Safe signers send a tiny WHYPE amount out with the
  2-of-3 threshold.
- [ ] Phones: open `http://<this PC's LAN IP>:3213` in MetaMask Mobile's and Rabby Mobile's in-app browsers.
  Connect, check the network prompt, browse Explore, the token page and Portfolio, and do one small buy (A9). The app
  has no WalletConnect. If the in-app browser refuses plain http on the LAN, leave this row for the production URL.

## Production only (after the final GO deploy)

- [ ] A1 and A2 with real Pinata: a 500 KB PNG pins. A 2 MB GIF, an `.svg` and a renamed text file are refused, and
  nothing is pinned.
- [ ] WALLET-QA Part 2 on `https://modesenyapszn.vercel.app`: rows 1–6, 12 and 13, phones, and a normal phone browser.

## GO #4 (keeper activation), not in GO #3

- [ ] C2–C4, C7 and C8 on mainnet. These need the keeper host, its gas wallet, the `mopsy-keeper` RPC app and the
  webhook.
