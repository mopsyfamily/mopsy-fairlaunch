# MOPSY wallet infrastructure on Elysium (chain 99901)

Checked 2026-12-03 against mainnet (block ~15,542,500) and rehearsed on a fork. Nothing in this guide was created or
funded on mainnet.

## What Elysium supports

| Component | Status | Evidence |
|---|---|---|
| Safe 1.4.1 contracts (SafeL2, Safe, SafeProxyFactory, CompatibilityFallbackHandler, MultiSend, MultiSendCallOnly, SignMessageLib, CreateCall, SimulateTxAccessor) | **Officially supported.** Every one is deployed at its canonical address; each runtime code hash equals Safe's official registry (`safe-global/safe-deployments`), which lists chain 99901 as `canonical` | live `codehash` vs registry `codeHash`: 9/9 match |
| Safe 1.3.0 contracts | Present with matching code, but not listed for 99901 in the registry | use 1.4.1 |
| Safes in real use | 29 created through the 1.4.1 factory in the last 2M blocks; 13 have executed transactions, including 2-of-N and 3-of-N Safes (one at nonce 17) | factory `ProxyCreation` logs, `nonce()` |
| **Safe{Wallet} web app / transaction service** | **Not available**: Safe's config service has no chain 99901 (59 chains listed, none Elysium) | `safe-config.safe.global/api/v1/chains/99901` → 404 |
| Execution without the app | **Works**: on-chain `approveHash` by each signer from a hardware wallet, then `execTransaction`. `ops/safe-tx.sh` prints the exact commands. | rehearsed on a fork: creation, role checks, a 2-of-3 owner transaction |
| Costs at 0.5 gwei | Safe creation ≈ 0.00016 HYPE; each approval ≈ 0.00003 HYPE | fork estimates |

**Conclusion: use Safe 1.4.1 (SafeL2).** No contract change and no alternative are needed. The missing web app is
replaced by `cast` with hardware wallets: it is slower to use, but needs no off-chain service, and every step is
visible on chain.

## What the deployment gates require (`script/DeployChecks.sol`), plus the extra checks

**Owner Safe:**
- singleton is canonical Safe 1.4.1 or 1.3.0, threshold ≥ 2;
- the deployer is not a signer, and the treasury is not a signer;
- it differs from the deployer and the treasury.

**Treasury Safe:**
- the same singleton and threshold rules;
- the deployer and the owner are not signers;
- it differs from the owner and the deployer.

**Deployer:**
- an EOA with balance ≥ 0.05 HYPE, owning no Safe role;
- the predicted addresses must be empty.

**Extra checks in `ops/safe-check.sh` (not in the gates):**
- no modules, which could act without signatures;
- no guard;
- the canonical 1.4.1 fallback handler;
- a warning when losing one signer would lock the Safe.

Run it on any Safe, any time, read-only:

```
R=https://rpc.elysium.kinetiq.xyz bash ops/safe-check.sh 0x<safe> 0x<deployer> 0x<the other Safe>
```

## Step by step (what you do)

### 1. Choose the signers (no transactions)

- **Owner Safe, 2 of 3.** This Safe can only disable or re-enable quote assets for future launches (the emergency
  lever), so it is rarely used.
- **Treasury Safe, 2 of 3.** It receives every protocol fee, **forever** (it can't be replaced later), so it is the
  more important one.
- **Signers on hardware wallets.**
  - Each signer is a hardware-wallet address (Ledger works with `cast --ledger`; Trezor with `--trezor`).
  - Use 3 different people or devices per Safe.
  - Prefer different signers for the two Safes; at least don't reuse one device for everything.
- **Never the deployer.** The deployer must not be a signer of either Safe.
- **Gas.** Every signer who approves needs about 0.01 HYPE for gas (each approval is one small transaction).
- **Send me the six signer addresses.** Addresses only.

### 2. Create the deployer key (on your machine; nothing leaves it)

```powershell
cast wallet new mopsy-deployer --eoa
```

- **What it does:**
  - asks for a password (hidden);
  - writes an encrypted keystore (scrypt, AES-128-CTR) to `~/.foundry/keystores/mopsy-deployer`;
  - prints **only the address**, never the private key. Verified with a throwaway key.
- **Backups:**
  - store the password in your password manager;
  - copy the keystore file to an offline backup;
  - never paste the key or the file anywhere.
- **Check the address:** `cast wallet address --account mopsy-deployer`.
- **Fund it** with 0.05 HYPE from your own wallet when you are ready to deploy. Send nothing else from it: any other
  transaction changes the deployment addresses.
- **Alternative:** a dedicated Ledger account (`--ledger --mnemonic-derivation-path …`), used only for this.
- **Send me the deployer address.** Address only.

### 3. Rehearsal with your exact addresses (I run it; keyless, local fork)

With your six signer addresses and the deployer address, I run:

```
OWNER_SIGNERS="[a1,a2,a3]" TREASURY_SIGNERS="[b1,b2,b3]" OWNER_SALT=<n> TREASURY_SALT=<m> DEPLOYER=<deployer> bash ops/rehearse-mainnet.sh
```

On a fork it:
1. creates both Safes exactly as you will;
2. checks them;
3. runs every deploy gate, the deploy and Verify;
4. drills a 2-of-3 owner transaction with two of your signers;
5. checks the website config and the keeper guard.

Safe addresses are deterministic (CREATE2), so **the Safe addresses it prints are the addresses your mainnet Safes
will have** with the same signers and salts. It must end with `REHEARSAL PASSED`.

### 4. Create the two Safes on mainnet (SENDS; your approval; ≈ 0.0002 HYPE each)

Any funded wallet can send these (for example signer a1 for the owner Safe and b1 for the treasury). Run once per
Safe, with that Safe's signers and salt:

```powershell
$RPC="https://rpc.elysium.kinetiq.xyz"; $Z="0x0000000000000000000000000000000000000000"
$INIT = cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "[<s1>,<s2>,<s3>]" 2 $Z 0x 0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99 $Z 0 $Z
# 1. predict (read-only): must equal the address from step 3
cast call 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 "createProxyWithNonce(address,bytes,uint256)(address)" 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762 $INIT <salt> --rpc-url $RPC
# 2. create (SENDS)
cast send 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 "createProxyWithNonce(address,bytes,uint256)" 0x29fcB43b46531BcA003ddC8FCB67FFE91900C762 $INIT <salt> --rpc-url $RPC --ledger --from <your funded address>
# 3. check (read-only): must print PASS
$env:R=$RPC; bash ops/safe-check.sh <new safe> <deployer> <other safe>
```

### 5. Prove each Safe can execute (SENDS; recommended before deploying)

A zero-value transaction from each Safe to itself uses its signers exactly as a real one would:

```
R=https://rpc.elysium.kinetiq.xyz bash ops/safe-tx.sh <safe> <safe> 0x <signer 1> <signer 2>
```

It prints the Safe transaction hash and three commands:
1. two signers approve on their devices, after checking the hash;
2. you check that both approvals are on chain;
3. one signer executes.

Afterwards the Safe's `nonce()` is 1. Rehearsed on a fork: the printed commands advanced the nonce.

### 6. Send me the three addresses

Send the owner Safe, the treasury Safe and the deployer. I then:
- run `ops/safe-check.sh` on mainnet;
- run `ops/rehearse-mainnet.sh` with `OWNER`, `TREASURY` and `DEPLOYER`, which uses your real Safes from forked
  state;
- run the mainnet dry run (GO-LIVE.md §2), which prints the plan for review.

Nothing deploys until your GO.

## Later: owner Safe operations

The only owner action is `setQuoteAsset`. To disable new launches in an incident:

```
R=https://rpc.elysium.kinetiq.xyz bash ops/safe-tx.sh <owner Safe> <factory> "$(cast calldata 'setQuoteAsset(address,bool)' 0xbA876237B0F021A6c6D852d6c26E107997cC5E81 false)" <signer> <signer>
```

The treasury Safe moves funds the same way: `to` is the WHYPE token, and `data` is
`cast calldata 'transfer(address,uint256)' <to> <amount>`.
