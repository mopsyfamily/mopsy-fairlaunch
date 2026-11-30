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

Rabby on the fork: Rabby needs the custom network added the same way, and may warn that the chain ID belongs to Elysium mainnet. That warning is expected here.

## Part 2: production URL (after deployment)

Use the production site, a real wallet, and no transactions (D3 covers the one real launch):
- Steps 1–6, 12 and 13 above, on desktop MetaMask and Rabby.
- On a phone: open `https://mopsy.family` in the MetaMask or Rabby app's built-in browser. Connect, check the network prompt, and browse Explore, a token page and Portfolio.
- In a phone's normal browser (no wallet), "Connect wallet" should say to open the page in a wallet app's built-in browser.
- If the wallet does not know Elysium yet, step 6 must add it with the public RPC `https://rpc.elysium.kinetiq.xyz`, never the site's dedicated endpoint.
