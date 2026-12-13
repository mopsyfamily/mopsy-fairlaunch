import type { BrowserContext, Page } from "@playwright/test";

// E2E_FORK_RPC runs a second fork beside the usual one (another port); 8545 stays the default.
export const FORK_RPC = process.env.E2E_FORK_RPC ?? "http://127.0.0.1:8545";

type Opts = {
  account: string;
  startChainId: number;
  rpc: string;
  /** Also announce the wallet through EIP-6963 under these names (several installed wallets). */
  announce: string[];
  /** No window.ethereum at all: no wallet installed. */
  none: boolean;
  /** The wallet doesn't know Elysium yet: switching fails with 4902 until the app adds it (wallet_addEthereumChain). */
  unknownChain: boolean;
};

/**
 * A minimal EIP-1193 wallet injected as window.ethereum, so the app runs its normal injected-wallet path.
 * Every request is forwarded to the local anvil fork, which signs with its unlocked test accounts:
 * no private keys in the test. Test hooks on window.__wallet:
 *   rejectNext = true        -> the next eth_sendTransaction fails like a user rejection (4001)
 *   authorized = false       -> every send fails with 4100 until wallet_requestPermissions (MetaMask 13)
 *   failAdd = true           -> wallet_addEthereumChain fails (a wallet that can't add networks from a site)
 *   rejectConnect = true     -> the next eth_requestAccounts fails the same way
 *   setAccount(a) / setChain(id) -> the wallet switches account or network itself, emitting the events
 */
function provider({ account, startChainId, rpc, announce, none, unknownChain }: Opts) {
  if (none) return;
  const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
  const emit = (ev: string, ...a: unknown[]) => (listeners[ev] ?? []).forEach((f) => f(...a));
  const key = "__wallet";
  const state = {
    account: sessionStorage.getItem(`${key}_account`) ?? account,
    chainId: Number(sessionStorage.getItem(`${key}_chain`) ?? startChainId),
    connected: sessionStorage.getItem(`${key}_connected`) === "1",
    rejectNext: false,
    authorized: true,
    permissionRequests: 0,
    rejectConnect: false,
    sent: [] as string[],
    known: !unknownChain,
    failAdd: false,
    added: [] as unknown[],
    setAccount(a: string) {
      state.account = a;
      sessionStorage.setItem(`${key}_account`, a);
      emit("accountsChanged", [a]);
    },
    setChain(id: number) {
      state.chainId = id;
      sessionStorage.setItem(`${key}_chain`, String(id));
      emit("chainChanged", `0x${id.toString(16)}`);
    },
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
          if (state.rejectConnect) {
            state.rejectConnect = false;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          state.connected = true;
          sessionStorage.setItem(`${key}_connected`, "1");
          emit("accountsChanged", [state.account]);
          return [state.account];
        case "eth_accounts":
          return state.connected ? [state.account] : [];
        case "eth_chainId":
          return `0x${state.chainId.toString(16)}`;
        case "net_version":
          return String(state.chainId);
        case "wallet_addEthereumChain":
          if (state.failAdd) throw Object.assign(new Error("Could not add the network"), { code: -32603 });
          // Like MetaMask and Rabby: adding the network also switches to it.
          state.added.push(params?.[0]);
          state.known = true;
          state.setChain(parseInt((params?.[0] as { chainId: string }).chainId, 16));
          return null;
        case "wallet_switchEthereumChain":
          if (!state.known && parseInt((params?.[0] as { chainId: string }).chainId, 16) === 99901)
            throw Object.assign(new Error("Unrecognized chain ID. Try adding the chain using wallet_addEthereumChain first."), { code: 4902 });
          state.setChain(parseInt((params?.[0] as { chainId: string }).chainId, 16));
          return null;
        case "wallet_requestPermissions":
          state.permissionRequests++;
          state.authorized = true;
          return [{ parentCapability: "eth_accounts" }];
        case "wallet_revokePermissions":
          return [];
        case "eth_sendTransaction": {
          if (state.rejectNext) {
            state.rejectNext = false;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          if (!state.authorized)
            throw Object.assign(new Error("The requested account and/or method has not been authorized by the user."), { code: 4100 });
          if (state.chainId !== 99901) throw Object.assign(new Error("Wallet is on another chain"), { code: 4901 });
          const tx = { ...(params?.[0] as object), from: state.account };
          // Every send is also logged in sessionStorage (survives reloads) for failure diagnostics.
          const log = JSON.parse(sessionStorage.getItem(`${key}_log`) ?? "[]");
          try {
            const hash = await rpcCall(method, [tx]);
            state.sent.push(hash);
            log.push({ hash, at: Date.now(), from: state.account });
            return hash;
          } catch (e) {
            log.push({ error: String((e as Error).message), at: Date.now(), from: state.account });
            throw e;
          } finally {
            sessionStorage.setItem(`${key}_log`, JSON.stringify(log));
          }
        }
        default:
          return rpcCall(method, params);
      }
    },
  };
  (window as unknown as { ethereum: unknown; __wallet: unknown }).ethereum = eth;
  (window as unknown as { __wallet: unknown }).__wallet = state;

  // EIP-6963: announce on load and whenever the app asks.
  const icon = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAxIDEnLz4=";
  const announceAll = () =>
    announce.forEach((name, i) =>
      window.dispatchEvent(
        new CustomEvent("eip6963:announceProvider", {
          detail: Object.freeze({ info: { uuid: `00000000-0000-4000-8000-00000000000${i}`, name, icon, rdns: `test.wallet.${i}` }, provider: eth }),
        }),
      ),
    );
  window.addEventListener("eip6963:requestProvider", announceAll);
  announceAll();
}

export async function injectWallet(
  ctx: BrowserContext,
  account: string,
  startChainId = 99901,
  extra: Partial<Pick<Opts, "announce" | "none" | "unknownChain">> = {},
) {
  await ctx.addInitScript(provider, {
    account,
    startChainId,
    rpc: FORK_RPC,
    announce: extra.announce ?? [],
    none: extra.none ?? false,
    unknownChain: extra.unknownChain ?? false,
  });
}

const w = (page: Page) => page.evaluate.bind(page);

export async function rejectNextTx(page: Page) {
  await w(page)(() => ((window as unknown as { __wallet: { rejectNext: boolean } }).__wallet.rejectNext = true));
}

/** Like MetaMask 13 after a network was added mid-session: every send fails with 4100 until access is granted again. */
export async function unauthorizeSends(page: Page) {
  await w(page)(() => ((window as unknown as { __wallet: { authorized: boolean } }).__wallet.authorized = false));
}

export async function permissionRequests(page: Page) {
  return page.evaluate(() => (window as unknown as { __wallet: { permissionRequests: number } }).__wallet.permissionRequests);
}

export async function rejectNextConnect(page: Page) {
  await w(page)(() => ((window as unknown as { __wallet: { rejectConnect: boolean } }).__wallet.rejectConnect = true));
}

export async function sentCount(page: Page) {
  return page.evaluate(() => (window as unknown as { __wallet: { sent: string[] } }).__wallet.sent.length);
}

export async function walletSetAccount(page: Page, account: string) {
  await page.evaluate((a) => (window as unknown as { __wallet: { setAccount: (a: string) => void } }).__wallet.setAccount(a), account);
}

export async function walletSetChain(page: Page, id: number) {
  await page.evaluate((c) => (window as unknown as { __wallet: { setChain: (c: number) => void } }).__wallet.setChain(c), id);
}

/** The networks the app asked this page's wallet to add (wallet_addEthereumChain parameters). */
export async function addedChains(page: Page): Promise<{ chainId: string; rpcUrls: string[] }[]> {
  return page.evaluate(() => (window as unknown as { __wallet: { added: { chainId: string; rpcUrls: string[] }[] } }).__wallet.added);
}

/** Every transaction this page's wallet tried to send (hash or error), across reloads. */
export async function sendLog(page: Page): Promise<{ hash?: string; error?: string; at: number; from: string }[]> {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem("__wallet_log") ?? "[]"));
}
