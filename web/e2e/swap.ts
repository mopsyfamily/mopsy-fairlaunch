import { createWalletClient, maxUint160, maxUint256, type Address } from "viem";
import { fairLaunchFactoryAbi, launchTokenAbi } from "../src/lib/abi";
import { V4, WHYPE } from "../src/lib/chain";
import { erc20Abi, permit2Abi, universalRouterAbi, whypeAbi } from "../src/lib/external";
import { exactInSwap, poolKey } from "../src/lib/mopsy";
import { anvil, forkTransport, rpc } from "./chain";

/** Trades on the fork the way the app does (wrap, Permit2, Universal Router), from an unlocked anvil account. */
export async function trade(factory: Address, id: bigint, who: Address, side: "buy" | "sell", amount: bigint) {
  const w = createWalletClient({ account: who, transport: forkTransport() });
  const done = async (hash: `0x${string}`) => {
    const r = await rpc.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`reverted ${hash}`);
  };
  const l = await rpc.readContract({ address: factory, abi: fairLaunchFactoryAbi, functionName: "getLaunch", args: [id] });
  const hook = await rpc.readContract({ address: factory, abi: fairLaunchFactoryAbi, functionName: "hook" });
  const tokenIn = side === "buy" ? WHYPE : l.token;
  if (side === "buy") {
    await anvil.setBalance({ address: who, value: amount * 2n + 10n ** 19n });
    await done(await w.writeContract({ chain: null, address: WHYPE, abi: whypeAbi, functionName: "deposit", value: amount }));
  }
  await done(await w.writeContract({ chain: null, address: tokenIn, abi: erc20Abi, functionName: "approve", args: [V4.permit2, maxUint256] }));
  await done(
    await w.writeContract({ chain: null, address: V4.permit2, abi: permit2Abi, functionName: "approve", args: [tokenIn, V4.universalRouter, maxUint160, 2 ** 47] }),
  );
  const key = poolKey(l, hook);
  const zeroForOne = tokenIn.toLowerCase() === key.currency0.toLowerCase();
  const { commands, inputs } = exactInSwap(key, zeroForOne, amount, 0n);
  const block = await rpc.getBlock();
  await done(
    await w.writeContract({ chain: null, address: V4.universalRouter, abi: universalRouterAbi, functionName: "execute", args: [commands, inputs, block.timestamp + 600n] }),
  );
  return rpc.readContract({ address: l.token, abi: launchTokenAbi, functionName: "balanceOf", args: [who] });
}
