#!/usr/bin/env bash
# Prepare a Safe transaction on Elysium without Safe{Wallet} (it does not list chain 99901). Read-only: prints the Safe
# transaction hash and the exact commands. Each of <threshold> signers approves the hash on chain from their own
# hardware wallet (approveHash); then any signer executes. Signatures are "approved hash" entries, sorted by signer.
#   ops/safe-tx.sh <safe> <to> <calldata> <signer> <signer> [...]     RPC: $R (default the public Elysium RPC)
# Example (owner Safe disables WHYPE for new launches):
#   ops/safe-tx.sh 0x<owner Safe> 0x<factory> "$(cast calldata 'setQuoteAsset(address,bool)' 0xbA876237B0F021A6c6D852d6c26E107997cC5E81 false)" 0x<signer A> 0x<signer B>
set -euo pipefail
R=${R:-https://rpc.elysium.kinetiq.xyz}
SAFE=${1:?usage: ops/safe-tx.sh <safe> <to> <calldata> <signer> <signer> [...]}; TO=${2:?to}; DATA=${3:?calldata}; shift 3
[ $# -ge 2 ] || { echo "give at least the threshold's number of signers"; exit 1; }
Z=0x0000000000000000000000000000000000000000
threshold=$(cast call "$SAFE" "getThreshold()(uint256)" --rpc-url "$R")
owners=$(cast call "$SAFE" "getOwners()(address[])" --rpc-url "$R")
[ $# -ge "$threshold" ] || { echo "the Safe needs $threshold signers, $# given"; exit 1; }
for s in "$@"; do grep -qi "${s:2}" <<<"$owners" || { echo "$s is not a signer of $SAFE"; exit 1; }; done
nonce=$(cast call "$SAFE" "nonce()(uint256)" --rpc-url "$R")
SIG="getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)"
hash=$(cast call "$SAFE" "$SIG" "$TO" 0 "$DATA" 0 0 0 0 $Z $Z "$nonce" --rpc-url "$R")
sigs=0x
for s in $(printf '%s\n' "$@" | sort -f); do sigs+=$(printf '%064s' "${s:2}" | tr ' ' 0)$(printf '%064d' 0)01; done
cat <<EOF
Safe        $SAFE (threshold $threshold, nonce $nonce, chain $(cast chain-id --rpc-url "$R"))
Call        to $TO, value 0, operation CALL
Data        $DATA
Decoded     $(cast 4byte-calldata "$DATA" 2>/dev/null | tr '\n' ' ' || true)
Safe tx     $hash   (every signer checks this hash on their device before approving)

1. Each signer approves (one transaction each, from their hardware wallet):
EOF
for s in "$@"; do echo "   cast send $SAFE \"approveHash(bytes32)\" $hash --rpc-url \$RPC --ledger --from $s"; done
cat <<EOF

2. Check the approvals (read-only), each must print 1:
EOF
for s in "$@"; do echo "   cast call $SAFE \"approvedHashes(address,bytes32)(uint256)\" $s $hash --rpc-url \$RPC"; done
cat <<EOF

3. Any signer executes (only valid at nonce $nonce; if another Safe transaction executes first, run this script again):
   cast send $SAFE "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" $TO 0 $DATA 0 0 0 0 $Z $Z $sigs --rpc-url \$RPC --ledger --from <one of the signers>
EOF
