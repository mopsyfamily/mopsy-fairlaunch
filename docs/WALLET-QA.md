# Real-wallet QA (MetaMask, Rabby, phone)

The automated suite (`web/e2e`) drives a scripted EIP-1193 wallet. It can't press buttons inside a real wallet extension, so this checklist is run by a person. Record the date, wallet versions and any failure.

**Part 1** runs on a local Elysium fork: real wallet software, worthless test funds, nothing reaches mainnet. **Part 2** runs on the production URL after deployment and only connects and reads, except D3 in DEPLOYMENT.md.

## Part 1: local fork (before GO)

Setup, from `web/e2e/README.md`: anvil fork on `127.0.0.1:8545`, MOPSY deployed on it, the fork build served on `http://localhost:3211`.

In the wallet, use a **separate browser profile** with no real accounts in it:
1. Add a network: name "Elysium fork", RPC `http://127.0.0.1:8545`, chain ID `99901`, symbol HYPE.
2. Import anvil test accounts #1 and #2. Their keys come from anvil's public test mnemonic, so these accounts must never hold real funds. Print them in a terminal and paste each into the wallet's "Import account" yourself:
   ```powershell
   cast wallet private-key --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 1
   cast wallet private-key --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 2
   ```
   On the fork each holds 10,000 HYPE; the app wraps HYPE into WHYPE when you buy.
3. Wallet-specific setup, learned in the 2026-12-03 real-wallet run (MetaMask 13.59.0, Rabby 0.94.18):
   - **Rabby already knows Elysium (99901) and uses its own mainnet node for it**, ignoring the site's suggested
     network. Before signing anything on the fork, set Rabby → Settings → Modify RPC URL → Elysium →
     `http://127.0.0.1:8545`, then check that Rabby shows the fork balance (10,000 HYPE), not your mainnet balance.
     Delete the custom RPC afterwards. Rabby's pre-sign simulation still runs on mainnet, so on the fork it reports
     "Simulation Failed" for every MOPSY transaction; that is expected here and must be re-checked on mainnet.
   - **MetaMask crashes (out of memory) after importing anvil account #0** (`0xf39F…2266`): it downloads that public
     address's huge spam history. Use a fresh MetaMask wallet ("Create a new wallet") and fund it on the fork with
     `cast rpc anvil_setBalance <address> 0x3635C9ADC5DEA00000 --rpc-url http://127.0.0.1:8545`.
   - MetaMask 13 shows requests in its **side panel**, Rabby in a popup window.
   - **Resetting the fork (an automated `npm run e2e` run reverts it) leaves the wallets' cached nonces ahead of the
     fork**: their next transaction sits queued forever (`cast rpc txpool_inspect`). Either clear the wallet's pending
     data (MetaMask: Settings → Advanced → Clear activity tab data; Rabby: Settings → Clear pending), or set the fork
     nonce to the queued one plus one with `cast rpc anvil_setNonce <address> <hex> --rpc-url http://127.0.0.1:8545`
     after `cast rpc anvil_dropAllTransactions`.

| # | Step | Expected |
|---|---|---|
| 1 | Open the site with the wallet locked, click "Connect wallet" | The wallet asks to unlock, then to connect; the header shows the address |
| 2 | Reject the connection request | "Cancelled in your wallet." under the button; nothing connected |
| 3 | With MetaMask **and** Rabby installed, click "Connect wallet" | A "Choose a wallet" list with both; each one connects |
| 4 | Reload | Still connected, without a prompt |
| 5 | Switch account in the wallet | The header and Portfolio follow the new account; any finished transaction state resets |
| 6 | Switch the wallet to Ethereum mainnet | The header shows "Switch to Elysium"; clicking it brings a wallet prompt; approving returns to the fork network |
| 7 | Create a Pure Fair launch, **reject** in the wallet | "Cancelled in your wallet. Nothing was sent."; no launch appears |
| 8 | Create it again and approve | Pending, then confirmed, with an explorer link; the token page opens |
| 9 | Buy (approvals, then swap), then sell | Each prompt shows chain 99901; balances update after confirmation |
| 10 | Stop anvil for 20 seconds, then restart it | The page says "The ledger could not be read. Retrying automatically.", then recovers without a reload |
| 11 | Claim rewards, release vesting (Portfolio) | Buttons enable only when there is something to claim or release |
| 12 | Disconnect from the header menu, reload | Stays disconnected |
| 13 | Console open throughout | No `Content-Security-Policy` errors |
| 14 | Create a launch **with links** (website, X, one extra link), Pure Fair and then Flexible | The wallet's confirm screen shows the factory as the recipient and a longer data field. It is the `launch` call plus the links JSON at the end, and the wallet must not modify or reject it. The token page then shows the links |
| 15 | On the confirm screen, check the gas limit | It is the app's estimate plus 25% + 25,000. Leave it as is; lowering it can make the launch or a later swap run out of gas |
| 16 | Trade from account #2, then claim from account #1 on Portfolio right away, and again after an hour (or after `anvil` time travel) | Right away: little or nothing to claim. Holder shares stream over one hour. After the hour, the full share is claimable |
| 17 | Create with **Custom** supply `123,456,789,012,345` (Pure Fair), then with the **100B** preset (Flexible, one 12.5% allocation) | The review shows the exact number; after confirming, the token page shows the same total supply. Nothing is rounded |
| 18 | On a launch with a holder share: account #1 buys and holds; account #2 buys and then sells everything (its fees stream to #1). Account #1 then sells everything, so nobody holds. Run `cast rpc evm_increaseTime 7200 --rpc-url http://127.0.0.1:8545` then `cast rpc evm_mine --rpc-url http://127.0.0.1:8545`. Account #2 buys, then immediately opens Portfolio | Account #2 has **nothing** to claim right away (audit fix F-01). After another `evm_increaseTime 3600` + `evm_mine`, it can claim the paused remainder |

Rabby on the fork: Rabby needs the custom network added the same way, and may warn that the chain ID belongs to Elysium mainnet. That warning is expected here.

### Known real-wallet limitations

These follow from how the features work. They need checking in real wallets because the automated suite uses a scripted wallet.

- **Calldata display.** MetaMask and Rabby show the launch's data as hex, or as a decoded `launch(...)` call. The appended links are not decoded into readable text. That is expected; the links are previewed in the app's review step before signing.
- **Hardware wallets.** Ledger and Trezor may decline to clear-sign the launch because of the trailing bytes, and fall back to blind signing (or ask for it to be enabled). Launches without links are unaffected. Check this once per device.
- **Smart-contract wallets.** Safe, ERC-4337 accounts and EIP-7702 batches call the factory from a contract. The launch works, but the app does not show its links: links count only for a direct call from the recorded creator. Documented in `docs/TOKEN-LINKS.md`.
- **Gas edits.** A user who lowers the suggested gas limit can make a swap run out of gas. Settling the reward stream costs about 12k more gas once time has passed since the last settlement. Third-party frontends and bots that send a raw estimate with no margin have the same risk.
- **MetaMask 13 and a network added after connecting.** If Elysium is added through "Switch to Elysium" after the
  site connected, MetaMask 13.59 lists it as permitted but refuses every send with error 4100 (traced: the request
  reaches MetaMask's own provider with correct fields; Rabby, wagmi and the app are not involved). The app recovers:
  on 4100 it asks MetaMask for account access again (one extra "Connect this website" prompt) and retries once;
  4100 means nothing was sent, so nothing is sent twice. If that fails too, it says to disconnect and reconnect.
- **Rabby's decoding of new tokens.** Rabby shows a new launch token's approval as "Send Token 0 HYPE" and flags it,
  and shows the WHYPE approval to Permit2 as unlimited (the standard Uniswap pattern). Check both on mainnet.
- **Not tested here:** WalletConnect and mobile wallets other than an injected in-app browser. The app offers browser wallets only.

## Part 2: production URL (after deployment)

Use the production site, a real wallet, and no transactions (D3 covers the one real launch):
- Steps 1–6, 12 and 13 above, on desktop MetaMask and Rabby.
- On a phone: open `https://modesenyapszn.vercel.app` in the MetaMask or Rabby app's built-in browser. Connect, check the network prompt, and browse Explore, a token page and Portfolio.
- In a phone's normal browser (no wallet), "Connect wallet" should say to open the page in a wallet app's built-in browser.
- If the wallet does not know Elysium yet, step 6 must add it with the public RPC `https://rpc.elysium.kinetiq.xyz`, never the site's dedicated endpoint.

### What needs a person, and what is already automated

The browser suite (`web/e2e`) drives the same flows with a scripted EIP-1193 wallet: connect, reject, network switch, account switch, launch (both modes, with links and custom supply), buy, sell, claim, release, RPC outage, double-click and reload recovery. It cannot check what only real wallet software shows or does:
- the wallet's own prompts: unlock, connect, network add/switch, and the transaction confirm screens (rows 1, 2, 6, 14, 15);
- that MetaMask and Rabby side by side both answer EIP-6963 and both connect (row 3);
- session restore and disconnect persistence inside the real extension (rows 4, 12);
- the gas limit the wallet actually submits, and that it does not rewrite the data field (rows 14, 15);
- hardware-wallet signing of the launch with trailing link bytes (limitations above);
- phone in-app browsers (Part 2).

Record for each row: wallet name and version, browser, pass/fail, and a screenshot of any confirm screen.
