import type { BrowserContext, Page } from "@playwright/test";

export const FORK_RPC = "http://127.0.0.1:8545";

/**
 * A minimal EIP-1193 wallet injected as window.ethereum, so the app runs its normal injected-wallet path.
 * Every request is forwarded to the local anvil fork, which signs with its unlocked test accounts:
 * no private keys in the test. Two test hooks:
 *   window.__wallet.rejectNext = true  -> the next eth_sendTransaction fails like a user rejection (4001)
 *   start on another chain              -> exercises "Switch to Elysium" (wallet_switchEthereumChain)
 */
function provider({ account, startChainId, rpc }: { account: string; startChainId: number; rpc: string }) {
  const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
  const emit = (ev: string, ...a: unknown[]) => (listeners[ev] ?? []).forEach((f) => f(...a));
  const key = `__wallet_${account}`;
  const state = {
    chainId: Number(sessionStorage.getItem(`${key}_chain`) ?? startChainId),
    connected: sessionStorage.getItem(`${key}_connected`) === "1",
    rejectNext: false,
    sent: [] as string[],
  };
  let id = 0;
  const rpcCall = async (method: string, params: unknown) => {
    const res = await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: params ?? [] }),
    });
    const j = await res.json();
    if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
    return j.result;
  };
  const eth = {
    isMetaMask: true,
    on: (ev: string, f: (...a: unknown[]) => void) => ((listeners[ev] ??= []).push(f), eth),
    removeListener: (ev: string, f: (...a: unknown[]) => void) => ((listeners[ev] = (listeners[ev] ?? []).filter((x) => x !== f)), eth),
    async request({ method, params }: { method: string; params?: unknown[] }) {
      switch (method) {
        case "eth_requestAccounts":
          state.connected = true;
          sessionStorage.setItem(`${key}_connected`, "1");
          emit("accountsChanged", [account]);
          return [account];
        case "eth_accounts":
          return state.connected ? [account] : [];
        case "eth_chainId":
          return `0x${state.chainId.toString(16)}`;
        case "net_version":
          return String(state.chainId);
        case "wallet_switchEthereumChain": {
          const next = parseInt((params?.[0] as { chainId: string }).chainId, 16);
          state.chainId = next;
          sessionStorage.setItem(`${key}_chain`, String(next));
          emit("chainChanged", `0x${next.toString(16)}`);
          return null;
        }
        case "wallet_requestPermissions":
        case "wallet_revokePermissions":
          return [];
        case "eth_sendTransaction": {
          if (state.rejectNext) {
            state.rejectNext = false;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          if (state.chainId !== 99901) throw Object.assign(new Error("Wallet is on another chain"), { code: 4901 });
          const hash = await rpcCall(method, params);
          state.sent.push(hash);
          return hash;
        }
        default:
          return rpcCall(method, params);
      }
    },
  };
  (window as unknown as { ethereum: unknown; __wallet: unknown }).ethereum = eth;
  (window as unknown as { __wallet: unknown }).__wallet = state;
}

export async function injectWallet(ctx: BrowserContext, account: string, startChainId = 99901) {
  await ctx.addInitScript(provider, { account, startChainId, rpc: FORK_RPC });
}

export async function rejectNextTx(page: Page) {
  await page.evaluate(() => ((window as unknown as { __wallet: { rejectNext: boolean } }).__wallet.rejectNext = true));
}

export async function sentCount(page: Page) {
  return page.evaluate(() => (window as unknown as { __wallet: { sent: string[] } }).__wallet.sent.length);
}
