# Quote assets on Elysium

Checked 2026-12-02 against Elysium mainnet (chain 99901, block 15,152,052) with read-only calls. No address here is
assumed: each comes from the issuer's documentation and was read on chain.

| Asset | Address | Supply | In Uniswap v4 (PoolManager balance) | Upgradeable by | V1 status |
|---|---|---|---|---|---|
| **WHYPE** | `0xbA87…5E81` | 82,257 | 28,406 | EIP-1967 proxy, admin `0xce4C…42b9` (pinned implementation `0xf098…0542`, checked by DeployChecks) | **Enabled** (the only market) |
| kHYPE | `0x2488…E9d0` | 121,116 | 9,143 | beacon `0x659f…625E` | Liquid, **not enabled**: protocol fees are WHYPE-only |
| vkHYPE | `0x119e…485E` | 0.01 | 0 | beacon `0x659f…625E` | Not a usable market |
| kmHYPE | `0xa60a…aC96` | 0.01 | 0 | beacon `0x659f…625E` | Not a usable market |
| xStocks | none | — | — | — | **Not on Elysium** |

**xStocks.** The issuer's public assets API (`api.xstocks.fi/api/v2/public/assets`, 2026-12-02) lists deployments on
Ink, X Layer, Optimism, TON, Arbitrum, BNB Chain, Mantle, Solana, HyperEVM, Monad and Ethereum, and none on Elysium.
Kinetiq's ecosystem page lists xStocks as announced, and third-party launchpads list their own "stock" tokens on
99901. Those are unverified and not issuer deployments, so none is used.

**Enabling kHYPE later** needs:
- a hook that takes the protocol fee in that asset (or converts it), with a new hook and factory;
- a review of the beacon's implementation and transfer behaviour, like WHYPE's;
- a liquidity check at the time;
- `setQuoteAsset` from the owner Safe.

**How to recheck:** for each asset, run `symbol`, `decimals`, `totalSupply` and `balanceOf(PoolManager)`, then read the EIP-1967 implementation and beacon slots (see the
commands in this file's history), and query the xStocks assets API for `Elysium`.
