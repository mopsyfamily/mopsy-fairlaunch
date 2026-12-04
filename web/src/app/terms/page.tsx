import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/Legal";

export const metadata: Metadata = { title: "Terms" };

export default function Terms() {
  return (
    <LegalPage kicker="Terms" title="Terms of use" updated="4 December 2026">
      <section>
        <h2>1. What MOPSY is</h2>
        <p>
          MOPSY is a website (the &ldquo;interface&rdquo;) for creating token launches and trading launch tokens on the
          Elysium blockchain. Under it are smart contracts, Uniswap v4 and your own wallet. By using the interface you
          agree to these terms. If you don&rsquo;t agree, don&rsquo;t use it.
        </p>
      </section>

      <section>
        <h2>2. Non-custodial, no accounts</h2>
        <p>
          MOPSY never holds your funds, keys or seed phrase, and has no accounts. (Signing in with GitHub or X to claim
          social fees, below, only proves which account you control; it creates no MOPSY account.) Every transaction is shown in your
          wallet and only happens if you sign it. You are responsible for your wallet, its security, and checking what you
          sign. MOPSY can&rsquo;t reverse, cancel or refund a transaction.
        </p>
      </section>

      <section>
        <h2>3. How launches work</h2>
        <ul>
          <li>
            A launch writes its terms on chain once: supply, pool, fees, where fees go, any creator buy and lock, and the
            name, description, image reference and links. Nobody, including MOPSY, can change them afterwards.
          </li>
          <li>The launch&rsquo;s liquidity is locked permanently. It can&rsquo;t be withdrawn by the creator or by MOPSY.</li>
          <li>
            Each trade pays the launch&rsquo;s trading fee, which includes 0.4% that goes to the MOPSY treasury, plus the
            Uniswap pool&rsquo;s 1% fee. The interface shows both before you trade, and your wallet shows the network fee.
          </li>
          <li>
            The 1% pool fee is earned by the launch&rsquo;s locked liquidity position, which MOPSY holds, and it belongs to
            MOPSY, paid in both the launch token and WHYPE. It is not paid to the creator, the holders or any recipient. Only a
            MOPSY admin wallet can collect it, and only to a MOPSY recipient wallet; collecting can never touch the liquidity.
            Launch tokens collected this way are ordinary holdings of that recipient wallet: while it holds them, they earn
            holder rewards on launches that pay holder rewards, like anyone else&rsquo;s tokens, which leaves a smaller share
            for other holders. Anyone else who adds their own liquidity to a pool earns that position&rsquo;s fees as usual.
          </li>
          <li>
            The rest of the trading fee goes where the creator chose at launch: the creator wallet, holder rewards, and a
            recipient that is either a wallet or a GitHub or X account. An account is recorded by its numeric id, not its
            name.
          </li>
          <li>
            &ldquo;Graduation&rdquo; is only a progress milestone. Nothing migrates, unlocks or changes when it is
            reached.
          </li>
        </ul>
      </section>

      <section>
        <h2>3a. Social fee recipients (GitHub and X)</h2>
        <ul>
          <li>
            Fees for a GitHub or X account are held by the MOPSY social vault contract until the account&rsquo;s owner claims
            them. To claim, you sign in with that provider, sign a message with your wallet, and send the claim from that
            wallet. Claims are paid in WHYPE.
          </li>
          <li>
            Claiming depends on GitHub or X letting you sign in. If the account is suspended, locked or deleted, or the
            provider is unavailable, you can&rsquo;t claim until that changes. The balance stays in the vault: it has no
            expiry and nobody, MOPSY included, can move it anywhere else.
          </li>
          <li>
            A MOPSY server signs each claim authorization. The MOPSY Safe can pause claims or replace that server key, for
            example if the key is compromised; it can&rsquo;t take or redirect balances. While claims are paused, fees still
            accrue.
          </li>
          <li>
            Being named as a recipient is not an endorsement of the launch by that account&rsquo;s owner, who may not know
            about it.
          </li>
        </ul>
      </section>

      <section>
        <h2>4. Risks you accept</h2>
        <ul>
          <li>Anyone can create a launch. MOPSY does not review, vet or endorse launches, their creators or their links.</li>
          <li>Launch tokens are highly speculative and can lose all of their value. Prices can move sharply, and trades can fill at a worse price within your slippage limit.</li>
          <li>Names, images and links are chosen by creators and can imitate other projects. Check them yourself.</li>
          <li>
            Smart contracts, the Elysium network, RPC providers, IPFS, wallets and this interface can have bugs, outages
            or delays, which can cause losses.
          </li>
          <li>Holder reward payouts and fee distribution depend on on-chain activity and may be delayed.</li>
        </ul>
      </section>

      <section>
        <h2>5. No advice</h2>
        <p>
          Nothing on MOPSY is investment, financial, legal or tax advice, or an offer or recommendation to buy or sell
          anything. Make your own decisions, and get independent advice where you need it.
        </p>
      </section>

      <section>
        <h2>6. Your obligations</h2>
        <ul>
          <li>Use MOPSY only where it is lawful for you, and follow the laws that apply to you, including sanctions and tax rules.</li>
          <li>
            Don&rsquo;t use it to defraud or mislead others, manipulate markets, impersonate people or projects, or publish
            content that is unlawful or infringes others&rsquo; rights.
          </li>
          <li>Don&rsquo;t attack, overload or interfere with the interface or its upload service.</li>
        </ul>
      </section>

      <section>
        <h2>7. Content you publish</h2>
        <p>
          Creators are responsible for the names, descriptions, images and links they publish. Uploaded images are
          published on IPFS and can stay available indefinitely. On-chain terms are permanent. MOPSY may refuse uploads,
          and may restrict or stop providing the interface or any part of it, at any time.
        </p>
      </section>

      <section>
        <h2>8. Third-party services</h2>
        <p>
          MOPSY relies on services it doesn&rsquo;t control, including Elysium, Uniswap v4, wallet software, RPC
          providers, IPFS gateways and the hosting provider. Their terms apply to your use of them. See the{" "}
          <Link href="/privacy">privacy policy</Link> for the data they receive.
        </p>
      </section>

      <section>
        <h2>9. No warranty</h2>
        <p>
          The interface and the smart contracts are provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without
          warranties of any kind, express or implied. MOPSY does not guarantee that they are free of errors, secure,
          uninterrupted or fit for any purpose.
        </p>
      </section>

      <section>
        <h2>10. Limitation of liability</h2>
        <p>
          To the fullest extent permitted by law, MOPSY and its contributors are not liable for any loss of funds,
          tokens, profits or data, or for any indirect or consequential damages, arising from your use of the interface,
          the smart contracts or third-party services.
        </p>
      </section>

      <section>
        <h2>11. Changes</h2>
        <p>
          These terms may change. The date above shows the latest version, and using the interface after a change means
          you accept it.
        </p>
      </section>

      <section>
        <h2>Trademarks</h2>
        <p>
          HYPE and HYPERLIQUID are trademarks of Hyper Foundation. MOPSY is not affiliated with or endorsed by Hyper
          Foundation.
        </p>
      </section>
    </LegalPage>
  );
}
