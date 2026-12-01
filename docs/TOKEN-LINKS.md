# Token links: storage and verification

Creators can add a website, an X profile, a Telegram link and up to five labelled links (Discord, GitHub, Docs, …) in step 01 of the Create wizard. This page says exactly where those links live and how anyone can check them.

## Where they live

**In the launch transaction itself, after the ABI-encoded arguments of `FairLaunchFactory.launch(params)`.** Solidity reads only the bytes its parameters need and ignores trailing calldata. The factory, token, hook and locker are unchanged and behave identically with or without links. `test/LaunchMetadata.t.sol` launches the same parameters with and without a 2,048-byte suffix and gets the same token, pool, position and terms.

So the links are:
- **on chain:** part of the transaction that emitted `Launched(id, token, creator, …)`, signed by the creator's wallet;
- **verifiable:** anyone can fetch that transaction and decode them;
- **fixed at launch:** there is no way to edit them, because the contracts were not changed to allow it;
- **not token metadata:** explorers and wallets show them as raw calldata, not as token info, and the token contract knows nothing about them.

The calldata costs about 16 gas per byte on top of the launch, around 3–8k gas for a typical set of links.

## Format

```
utf8 JSON ‖ uint16 JSON byte length (big-endian) ‖ 4d4f50535901 ("MOPSY" 0x01)
```

```json
{"v":1,"w":"https://site.example/","x":"https://x.com/handle","t":"https://t.me/group","l":[["Docs","https://docs.example/"]]}
```

All keys except `v` are optional. The JSON is at most 2,048 bytes, which the form's own limits keep it under.

## Reading them (what the app does)

1. Find the launch block (cached binary/interpolation search over block timestamps), then the `Launched` log for the launch id.
2. Fetch that transaction. Its links count only if `to` is the factory and `from` is the launch's recorded `creator`. A launch made through another contract shows no links.
3. Decode the suffix and **re-validate every entry with the same rules as the form**. Anyone can append arbitrary bytes to their own launch, so invalid entries are dropped, never rendered.

## Validation rules (`web/src/lib/links.ts`, tested in `web/scripts/links.test.mjs`)

- **Scheme:** `https://` only. `http:`, `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`, `ws:`, `blob:` and any other scheme are rejected. A bare domain is normalised to `https://`.
- **Hosts:** public domain names only. Localhost, IP literals and single-label hosts are refused. Internationalised names are stored and shown as punycode, so look-alike domains are visible.
- **No hidden destinations:** no `user:password@`, no custom ports, no spaces, backslashes or control characters. Known link shorteners are refused, and so is any link that carries another link in its query or fragment (open-redirect patterns).
- **X field:** x.com or twitter.com, normalised to `https://x.com/<handle>`. **Telegram field:** t.me or telegram.me, normalised to `https://t.me/<name>`.
- **Labels:** 1–24 characters of letters, numbers, spaces and `. & + ' ( ) _ -`.
- **Limits:** URLs up to 200 characters; at most 5 additional links.

On Token Detail every link opens in a new tab with `rel="noopener noreferrer nofollow ugc"` and no referrer. It shows its real destination host next to the label. The panel notes that MOPSY checks the format, not the sites.

## Drafts

The Create wizard keeps the whole draft, links included, in `sessionStorage` for the tab, so it survives a reload. It is cleared once the launch confirms; after that, the links are read from chain.
