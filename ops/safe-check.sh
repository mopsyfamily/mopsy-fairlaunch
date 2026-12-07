#!/usr/bin/env bash
# Read-only check of a MOPSY role Safe on Elysium (or a fork): canonical Safe 1.4.1, threshold >= 2, no modules,
# no guard, canonical fallback handler, and none of the given excluded addresses as signers.
#   ops/safe-check.sh <safe> [excluded address ...]        RPC: $R (default the public Elysium RPC)
# EXPECT_NONCE=<n>: also require the Safe's nonce to be exactly n (a transaction since the review fails the check).
# Sends nothing. Exit code 0 only when every check passes.
set -uo pipefail
R=${R:-https://rpc.elysium.kinetiq.xyz}
SAFE=${1:?usage: ops/safe-check.sh <safe> [excluded address ...]}; shift
SAFE_L2_141=0x29fcB43b46531BcA003ddC8FCB67FFE91900C762
SAFE_141=0x41675C099F32341bf84BFc5382aF534df5C7461a
FALLBACK_141=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99
GUARD_SLOT=0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8    # GuardManager v1.4.1
FALLBACK_SLOT=0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5 # FallbackManager v1.4.1
fail=0
ok() { echo "  ok    $*"; }
bad() { echo "  FAIL  $*"; fail=1; }
lc() { tr 'A-F' 'a-f' <<<"$1"; }
slot_addr() { local v; v=$(cast storage "$SAFE" "$1" --rpc-url "$R"); echo "0x${v: -40}"; }

echo "Safe $SAFE on chain $(cast chain-id --rpc-url "$R")"
[ "$(cast code "$SAFE" --rpc-url "$R")" != 0x ] || { bad "no contract at this address"; exit 1; }
singleton=$(slot_addr 0x0)
case "$(lc "$singleton")" in
  "$(lc $SAFE_L2_141)") ok "singleton SafeL2 1.4.1 (canonical)" ;;
  "$(lc $SAFE_141)") ok "singleton Safe 1.4.1 (canonical)" ;;
  *) bad "singleton $singleton is not canonical Safe 1.4.1" ;;
esac
threshold=$(cast call "$SAFE" "getThreshold()(uint256)" --rpc-url "$R")
owners=$(cast call "$SAFE" "getOwners()(address[])" --rpc-url "$R")
n=$(tr ',' '\n' <<<"$owners" | grep -c 0x)
if [ "$threshold" -ge 2 ]; then ok "threshold $threshold of $n"; else bad "threshold $threshold (needs >= 2)"; fi
[ "$n" -gt "$threshold" ] && ok "a signer can be lost without locking the Safe" || echo "  warn  $threshold of $n: losing one signer locks the Safe"
echo "        signers $owners"
modules=$(cast call "$SAFE" "getModulesPaginated(address,uint256)(address[],address)" 0x0000000000000000000000000000000000000001 10 --rpc-url "$R" | head -1)
[ "$modules" = "[]" ] && ok "no modules" || bad "modules enabled: $modules (a module can act without signatures)"
guard=$(slot_addr $GUARD_SLOT)
[ "$guard" = 0x0000000000000000000000000000000000000000 ] && ok "no guard" || bad "guard set: $guard"
fb=$(slot_addr $FALLBACK_SLOT)
[ "$(lc "$fb")" = "$(lc $FALLBACK_141)" ] && ok "fallback handler canonical 1.4.1" || bad "fallback handler $fb is not the canonical 1.4.1 handler"
nonce=$(cast call "$SAFE" "nonce()(uint256)" --rpc-url "$R")
if [ -n "${EXPECT_NONCE:-}" ]; then
  [ "$nonce" = "$EXPECT_NONCE" ] && ok "nonce $nonce (expected)" || bad "nonce $nonce, expected $EXPECT_NONCE"
else
  echo "        nonce $nonce (not checked: set EXPECT_NONCE)"
fi
echo "        balance $(cast balance "$SAFE" --rpc-url "$R" -e) HYPE"
for x in "$@"; do
  if grep -qi "${x:2}" <<<"$owners"; then bad "$x must not be a signer"; else ok "$x is not a signer"; fi
done
[ $fail = 0 ] && echo "PASS" || echo "FAILED"
exit $fail
