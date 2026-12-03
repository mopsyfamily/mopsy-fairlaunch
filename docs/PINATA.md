# Pinata and Vercel setup for token image uploads

You do this once. It needs your Pinata account and your Vercel project. Never paste the JWT into chat, an issue, a
commit, or any `NEXT_PUBLIC_` variable. Until `PINATA_JWT` is set, uploads stay off and launches simply have no image.

Steps follow Pinata's and Vercel's documentation as of 2026-12-02. Where a page doesn't name a control, it's marked
*(label not documented)*.

## 1. Create a restricted Pinata API key

1. Sign in to Pinata and click **API Keys** in the left sidebar, then **New Key** (top right).
2. In the **New Key** dialog:
   - **Do not** make it an Admin key. Pinata describes Admin keys as having "full access over every endpoint".
   - Scope the key by selecting endpoints, and select **only `pinFileToIPFS`** (in the pinning endpoints
     *(section label not documented)*). Leave every other endpoint off, including `pinJSONToIPFS`, unpin, listing and
     key management.
   - Optional: set a limited number of uses *(label not documented)* if you want a hard cap.
   - Name it `mopsy-vercel-upload`.
3. Click **Create Key**. Pinata shows `pinata_api_key`, `pinata_api_secret_key` and the **JWT** once only; they can't
   be viewed again. Copy only the **JWT** into your password manager. You don't need the key/secret pair.
4. Optional check from your own machine (sends nothing anywhere else):
   ```
   curl -s -H "Authorization: Bearer <JWT>" https://api.pinata.cloud/data/testAuthentication
   ```

The server calls `POST https://api.pinata.cloud/pinning/pinFileToIPFS` with that JWT as a Bearer token. That
endpoint is current in Pinata's API reference, with no deprecation notice.

## 2. Store it in Vercel as a server-only secret

The production project is **`modesenyapszn`** in the team **`gonzlabs`** (root directory `web`). It was renamed from
`mopsy-fairlaunch`, and a `web/.vercel` folder left in an older checkout may still point at the old name, so the CLI
commands below assume a folder linked explicitly first:
```
npx vercel@68.0.0 link --yes --project modesenyapszn --scope gonzlabs
```

**Dashboard:** Vercel → team **gonzlabs** → project **modesenyapszn** → **Settings → Environment Variables** → **Add**:
- **Key:** `PINATA_JWT` (no `NEXT_PUBLIC_` prefix, so it never reaches the browser)
- **Value:** the JWT
- **Environments:** **Production** only. Add Preview only if you want uploads on protected previews.
- Mark it **Sensitive**, so it can't be read back from the dashboard.

**Or the CLI** (it prompts for the value, so it never appears in your shell history):
```
npx vercel@68.0.0 --scope gonzlabs env add PINATA_JWT production --sensitive
```

Optional: `NEXT_PUBLIC_IPFS_GATEWAY` = your Pinata dedicated gateway origin (for example
`https://<name>.mypinata.cloud`). It's public by design. Images are hash-checked in the browser, so any gateway is
safe to use.

The variable applies from the **next deployment**. The live pre-launch site keeps uploads off regardless
(`MOPSY_PRELAUNCH=1`), so nothing changes there until launch.

## 3. Rate-limit `/api/upload` in the Vercel Firewall

The app also limits uploads to 10 per IP per hour per server instance. A firewall rule enforces a limit across all
instances.

**Dashboard:** project **modesenyapszn** → **Firewall** → **Configure** → **+ New Rule**:
1. **Name:** `Upload rate limit`
2. **If:** **Request Path** · **Equals** · `/api/upload`. Also add a condition on the request method equal to
   `POST` *(method condition label not documented in the dashboard; the CLI below sets it explicitly)*.
3. **Then:** **Rate Limit** (accept the **Rate Limiting Pricing** dialog the first time).
4. **Fixed Window** · **Time Window** `60s` · **Request Limit** `5`, keyed on **IP**.
5. Follow-up action: **Too Many Requests (429)**, the default.
6. **Save Rule**, then **Review Changes** → **Publish**.

**Or the CLI** (the rule is staged until published):
```
npx vercel@68.0.0 --scope gonzlabs firewall rules add "Upload rate limit" \
  --condition '{"type":"path","op":"eq","value":"/api/upload"}' \
  --condition '{"type":"method","op":"eq","value":"POST"}' \
  --action rate_limit --rate-limit-algo fixed_window \
  --rate-limit-window 60 --rate-limit-requests 5 --rate-limit-keys ip \
  --rate-limit-action rate_limit --yes
npx vercel@68.0.0 --scope gonzlabs firewall diff
npx vercel@68.0.0 --scope gonzlabs firewall publish
```
Check `vercel firewall --help` for the exact `publish` confirmation flag in your CLI version.

**Plan limits** (Vercel docs): Hobby allows 1 rate-limit rule per project; Pro allows 40. Windows are 10 seconds to
10 minutes. The default response to limited requests is 429.

## 4. What the server checks on every upload (tested)

`node scripts/upload-check.mjs` runs these against a real `next start` and a local mock of Pinata (15/15 pass):

| Check | Response |
|---|---|
| Pre-launch site, or no `PINATA_JWT` | 503 |
| Missing or foreign `Origin` | 403 |
| More than 10 per IP per hour (per instance) | 429 with `Retry-After` |
| Over 1 MB | 413 |
| Not PNG, JPEG, GIF or WebP by its bytes (SVG refused), or bytes that don't match the declared type | 415 |
| Browser SHA-256 missing or different from the bytes received | 400 |
| Valid | 200 `{cid, mime, sha256}`. The JWT is sent only server-to-Pinata as a Bearer header |
| Client bundles and pages | contain no trace of the JWT, even when it is set at build time |

The launch records `[CID, type, SHA-256]`. Every page fetches the bytes and shows the image only if they hash to the
recorded value.

## 5. If the key leaks

Pinata → **API Keys** → **Revoke** the key. Create a new one (step 1), replace `PINATA_JWT` in Vercel (step 2) and
redeploy. Images already pinned stay valid: launches reference them by CID and hash, not by key.
