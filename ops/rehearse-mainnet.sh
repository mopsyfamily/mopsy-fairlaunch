#!/usr/bin/env bash
# Rehearse the mainnet deployment (docs/DEPLOYMENT.md B1-B5, C1, F, D2) on a LOCAL anvil fork. Sends nothing to
# mainnet: every transaction goes to $R, a fork started with
#   anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 8546 --chain-id 99901
# Three modes, no keys in any (the deployer and signers are impersonated on the fork):
#   OWNER, TREASURY, DEPLOYER: existing mainnet Safes and deployer, the exact procedure against them.
#   OWNER_SIGNERS, TREASURY_SIGNERS (+ OWNER_SALT, TREASURY_SALT), DEPLOYER: creates the Safes you are about to create
#     on mainnet (same addresses: CREATE2), checks them, and drills a 2-of-3 owner transaction with two of your signers.
#   nothing: the same with anvil test accounts.
# Needs: forge, cast, anvil, node. Writes deployments/rehearsal-{plan,record}.json (gitignored).
set -euo pipefail
shopt -s inherit_errexit # failures inside $(...) stop the script too
cd "$(dirname "$0")/.."
R=${R:-http://127.0.0.1:8546}
Z=0x0000000000000000000000000000000000000000
WHYPE=0xbA876237B0F021A6c6D852d6c26E107997cC5E81
[ "$(cast chain-id --rpc-url "$R")" = 99901 ] || { echo "not an Elysium fork at $R"; exit 1; }
case "$R" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "refusing: $R is not a local fork"; exit 1 ;; esac
cast rpc anvil_mine 1 --rpc-url "$R" >/dev/null # a just-started fork refuses eth_call until it has mined a block
j() { node -e 'const r=require(process.argv[2]); console.log(r[process.argv[1]])' "$1" "$(pwd)/$2"; }

DEPLOYER=${DEPLOYER:-0xa0Ee7A142d267C1f36714E4a8F75612F20a79720} # anvil #9 unless the real deployer is given
cast rpc anvil_impersonateAccount "$DEPLOYER" --rpc-url "$R" >/dev/null
if [ "$(cast balance "$DEPLOYER" --rpc-url "$R")" -lt 50000000000000000 ]; then
  cast rpc anvil_setBalance "$DEPLOYER" 0xB1A2BC2EC50000 --rpc-url "$R" >/dev/null # 0.05 HYPE, on the fork only
  echo "note: the deployer holds < 0.05 HYPE on mainnet; funded on the fork only. Fund it on mainnet before the plan."
fi
if [ -z "${OWNER:-}" ] || [ -z "${TREASURY:-}" ]; then
  # Your signer addresses (comma-separated, in brackets) and salts give the exact Safes you will create on mainnet:
  # Safe addresses are CREATE2-deterministic, so the addresses printed here are the mainnet addresses too.
  OWNER_SIGNERS=${OWNER_SIGNERS:-[0x70997970C51812dc3A010C7d01b50e0d17dc79C8,0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC,0x90F79bf6EB2c4f870365E785982E1f101E93b906]}
  TREASURY_SIGNERS=${TREASURY_SIGNERS:-[0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65,0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc,0x976EA74026E726554dB657fA54763abd0C3a0aa9]}
  OWNER_SALT=${OWNER_SALT:-990101}; TREASURY_SALT=${TREASURY_SALT:-990102}
  echo "== Roles: creating the owner and treasury Safes on the fork (2 of 3, canonical SafeL2 1.4.1, docs/WALLETS.md)"
  FACTORY_SAFE=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67; SAFE_L2=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762
  FALLBACK=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99; FUNDER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
  mk_safe() {
    local init addr
    init=$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" "$1" 2 $Z 0x $FALLBACK $Z 0 $Z)
    # A just-started anvil fork can refuse its first eth_call ("Excess blob gas not set"); retry briefly.
    for _ in 1 2 3; do addr=$(cast call $FACTORY_SAFE "createProxyWithNonce(address,bytes,uint256)(address)" $SAFE_L2 "$init" "$2" --rpc-url "$R" 2>/dev/null) && break; sleep 2; done
    [[ "${addr:-}" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "FAIL: could not predict the Safe address" >&2; return 1; }
    cast send $FACTORY_SAFE "createProxyWithNonce(address,bytes,uint256)" $SAFE_L2 "$init" "$2" --rpc-url "$R" --unlocked --from $FUNDER >/dev/null
    echo "$addr"
  }
  OWNER=$(mk_safe "$OWNER_SIGNERS" "$OWNER_SALT") || exit 1
  TREASURY=$(mk_safe "$TREASURY_SIGNERS" "$TREASURY_SALT") || exit 1
  DRILL=1
fi
export OWNER TREASURY
echo "owner    $OWNER  threshold $(cast call "$OWNER" 'getThreshold()(uint256)' --rpc-url "$R")"
echo "treasury $TREASURY  threshold $(cast call "$TREASURY" 'getThreshold()(uint256)' --rpc-url "$R")"
echo "deployer $DEPLOYER  balance $(cast balance "$DEPLOYER" --rpc-url "$R" -e) HYPE, nonce $(cast nonce "$DEPLOYER" --rpc-url "$R")"
echo "== Role checks (ops/safe-check.sh): canonical 1.4.1, threshold, no modules or guard, separation"
R=$R bash ops/safe-check.sh "$OWNER" "$DEPLOYER" "$TREASURY" || { echo "FAIL: owner Safe"; exit 1; }
R=$R bash ops/safe-check.sh "$TREASURY" "$DEPLOYER" "$OWNER" || { echo "FAIL: treasury Safe"; exit 1; }

echo "== B1 dry run: every gate enforced (no ALLOW_* overrides)"
PLAN=deployments/rehearsal-plan.json
DEPLOY_PLAN=$PLAN forge script script/Deploy.s.sol --rpc-url "$R" --sender "$DEPLOYER" >/dev/null
FEE_VAULT=$(j protocolFeeVault $PLAN); SOCIAL_VAULT=$(j socialVault $PLAN); HOOK=$(j hook $PLAN); FACTORY=$(j factory $PLAN)
echo "plan at block $(j planBlock $PLAN): fee vault $FEE_VAULT, social vault $SOCIAL_VAULT, hook $HOOK, factory $FACTORY"

echo "== B4 gates"
if forge script script/Deploy.s.sol --rpc-url "$R" --sender "$DEPLOYER" --unlocked --broadcast >/dev/null 2>&1; then echo "FAIL: broadcast without approval"; exit 1; fi
echo "refused without MOPSY_DEPLOY_APPROVED (expected)"
# Every reviewed value, as the operator pastes them from the plan.
export MOPSY_DEPLOY_APPROVED=99901 EXPECTED_DEPLOYER=$DEPLOYER EXPECTED_OWNER=$(j owner $PLAN) EXPECTED_TREASURY=$(j treasury $PLAN) \
  EXPECTED_LP_COLLECTOR=$(j lpCollector $PLAN) EXPECTED_LP_RECIPIENT=$(j lpRecipient $PLAN) EXPECTED_ATTESTER=$(j attester $PLAN) \
  EXPECTED_GUARDIAN=$(j guardian $PLAN) EXPECTED_FEE_VAULT=$FEE_VAULT EXPECTED_SOCIAL_VAULT=$SOCIAL_VAULT EXPECTED_HOOK=$HOOK EXPECTED_FACTORY=$FACTORY \
  EXPECTED_PLAN_HASH=$(j planHash $PLAN)
n0=$(cast nonce "$DEPLOYER" --rpc-url "$R")
refused() { # $1: label, $2: the gate's message; the rest: env overrides. Must stop at that gate and send nothing.
  local label=$1 want=$2 out; shift 2
  if out=$(env "$@" forge script script/Deploy.s.sol --rpc-url "$R" --sender "$DEPLOYER" --unlocked --broadcast 2>&1); then echo "FAIL: $label accepted"; exit 1; fi
  grep -qF "$want" <<<"$out" || { tail -5 <<<"$out"; echo "FAIL: $label refused for another reason"; exit 1; }
  [ "$(cast nonce "$DEPLOYER" --rpc-url "$R")" = "$n0" ] || { echo "FAIL: $label sent a transaction"; exit 1; }
  echo "refused with $label, nothing sent (expected)"
}
refused "a wrong EXPECTED_FACTORY" "factory address differs" EXPECTED_FACTORY=$FEE_VAULT
refused "another owner" "owner differs" EXPECTED_OWNER=$TREASURY
refused "another LP recipient" "LP recipient differs" EXPECTED_LP_RECIPIENT=$LP_COLLECTOR
refused "a non-Safe LP recipient" "LP_RECIPIENT: not a canonical Safe 1.4.1 proxy" LP_RECIPIENT=0x000000000000000000000000000000000000cAFE
refused "another attester" "attester differs" ATTESTER=0x000000000000000000000000000000000000F00d
refused "another guardian" "guardian differs" EXPECTED_GUARDIAN=$OWNER
refused "an ALLOW_* override" "ALLOW_* overrides" ALLOW_NON_SAFE_TREASURY=true
refused "a lower MIN_DEPLOYER_BALANCE" "MIN_DEPLOYER_BALANCE below" MIN_DEPLOYER_BALANCE=0
refused "a wrong EXPECTED_PLAN_HASH" "plan hash differs" EXPECTED_PLAN_HASH=0x$(printf '%064d' 1)
# Output is captured before matching: `grep -q` in a pipe would cut forge off and, with pipefail, read as a failure.
out=$(DEPLOY_PLAN=$PLAN forge script script/Deploy.s.sol --rpc-url "$R" --sender "$DEPLOYER" --unlocked --broadcast --slow 2>&1) || { tail -5 <<<"$out"; echo "FAIL: broadcast"; exit 1; }
grep -q "post-deploy checks passed" <<<"$out" || { echo "FAIL: post-deploy checks"; exit 1; }
echo "deployed on the fork; deployer nonce now $(cast nonce "$DEPLOYER" --rpc-url "$R")"

echo "== C1 verify and write the record"
out=$(FACTORY=$FACTORY PLAN=$PLAN WRITE_RECORD=1 RECORD=deployments/rehearsal-record.json forge script script/Verify.s.sol --tc Verify --rpc-url "$R" 2>&1) \
  || { tail -5 <<<"$out"; echo "FAIL: verify"; exit 1; }
grep -q "matches the reviewed plan" <<<"$out" || { echo "FAIL: verify did not compare with the plan"; exit 1; }
node -e 'const f=require("fs"),p=JSON.parse(f.readFileSync(process.argv[1]));p.attester="0x000000000000000000000000000000000000F00d";f.writeFileSync(process.argv[2],JSON.stringify(p))' "$PLAN" deployments/rehearsal-wrong.json
if FACTORY=$FACTORY PLAN=deployments/rehearsal-wrong.json forge script script/Verify.s.sol --tc Verify --rpc-url "$R" >/dev/null 2>&1; then echo "FAIL: verify accepted a different plan"; exit 1; fi
rm -f deployments/rehearsal-wrong.json
echo "verify refuses a plan with another attester (expected)"
grep -E "bytecode, wiring and ownership: OK|quote assets|WARNING" <<<"$out"

if [ "${DRILL:-0}" = 1 ]; then
  echo "== F incident lever, through the owner Safe (2 of 3)"
  # Two of the owner's signers, ascending (Safe requires sorted signatures), impersonated on the fork: no keys needed.
  SIGNERS=($(cast call "$OWNER" "getOwners()(address[])" --rpc-url "$R" | tr -d '[] ' | tr ',' ' ' | xargs -n1 | sort -f))
  S1=${SIGNERS[0]}; S2=${SIGNERS[1]}
  for s in $S1 $S2; do cast rpc anvil_impersonateAccount "$s" --rpc-url "$R" >/dev/null; cast rpc anvil_setBalance "$s" 0x56BC75E2D63100000 --rpc-url "$R" >/dev/null; done
  safe_exec() {
    local n h sig
    n=$(cast call "$OWNER" "nonce()(uint256)" --rpc-url "$R")
    h=$(cast call "$OWNER" "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)" "$FACTORY" 0 "$1" 0 0 0 0 $Z $Z "$n" --rpc-url "$R")
    for s in $S1 $S2; do cast send "$OWNER" "approveHash(bytes32)" "$h" --rpc-url "$R" --unlocked --from $s >/dev/null; done
    sig=0x$(printf '%064s' "${S1:2}" | tr ' ' 0)$(printf '%064d' 0)01$(printf '%064s' "${S2:2}" | tr ' ' 0)$(printf '%064d' 0)01
    cast send "$OWNER" "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" "$FACTORY" 0 "$1" 0 0 0 0 $Z $Z "$sig" --rpc-url "$R" --unlocked --from $S1 >/dev/null
  }
  if cast send "$FACTORY" "setQuoteAsset(address,bool)" $WHYPE false --rpc-url "$R" --unlocked --from $S1 >/dev/null 2>&1; then echo "FAIL: a single signer acted"; exit 1; fi
  echo "a single signer is refused (expected)"
  safe_exec "$(cast calldata 'setQuoteAsset(address,bool)' $WHYPE false)"; echo "disabled: isQuoteAsset(WHYPE) = $(cast call "$FACTORY" 'isQuoteAsset(address)(bool)' $WHYPE --rpc-url "$R")"
  safe_exec "$(cast calldata 'setQuoteAsset(address,bool)' $WHYPE true)"; echo "re-enabled: isQuoteAsset(WHYPE) = $(cast call "$FACTORY" 'isQuoteAsset(address)(bool)' $WHYPE --rpc-url "$R")"
fi

echo "== D2 frontend env check against the record (offline: production requires an https RPC)"
cd web
MOPSY_RECORD=../deployments/rehearsal-record.json NEXT_PUBLIC_FACTORY=$FACTORY node scripts/check-env.mjs --offline
if MOPSY_RECORD=../deployments/rehearsal-record.json NEXT_PUBLIC_FACTORY=$FEE_VAULT node scripts/check-env.mjs --offline >/dev/null 2>&1; then echo "FAIL"; exit 1; fi
echo "a factory other than the verified one is refused (expected)"
if MOPSY_PRELAUNCH=1 MOPSY_RECORD=../deployments/rehearsal-record.json NEXT_PUBLIC_FACTORY=$FACTORY node scripts/check-env.mjs --offline >/dev/null 2>&1; then echo "FAIL"; exit 1; fi
echo "MOPSY_PRELAUNCH together with a factory is refused (expected)"

echo "== Keeper on the fork: dry run, then the mainnet guard"
out=$(FACTORY=$FACTORY RPC_URL=$R KEEPER_DIR="$(mktemp -d)" node scripts/keeper.mjs 2>&1) || { tail -5 <<<"$out"; echo "FAIL: keeper dry run"; exit 1; }
tail -2 <<<"$out"
out=$(FACTORY=$FACTORY RPC_URL=https://rpc.elysium.kinetiq.xyz KEEPER_PRIVATE_KEY=0x01 KEEPER_DIR="$(mktemp -d)" node scripts/keeper.mjs --send 2>&1) \
  && { echo "FAIL: the keeper sent on mainnet"; exit 1; }
grep -q "without KEEPER_MAINNET=enabled" <<<"$out" || { echo "FAIL: keeper mainnet guard"; exit 1; }
echo "keeper refuses to send on mainnet without KEEPER_MAINNET=enabled (expected)"
echo "REHEARSAL PASSED: FACTORY=$FACTORY HOOK=$HOOK FEE_VAULT=$FEE_VAULT OWNER=$OWNER TREASURY=$TREASURY"
