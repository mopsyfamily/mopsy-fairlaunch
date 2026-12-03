import type { Metadata } from "next";
import { LegalPage } from "@/components/Legal";

export const metadata: Metadata = { title: "Privacy" };

export default function Privacy() {
  return (
    <LegalPage kicker="Privacy" title="Privacy policy" updated="3 December 2026">
      <section>
        <h2>The short version</h2>
        <p>
          MOPSY is a website for launching and trading tokens on the Elysium blockchain. It has no accounts, no sign-up,
          no cookies of its own and no analytics or advertising trackers. It never receives your private keys or seed
          phrase. What you do on chain is public by design, and some services the site depends on see your IP address.
          This page lists each of them.
        </p>
      </section>

      <section>
        <h2>1. Your wallet</h2>
        <p>
          You connect a browser wallet you already use, such as MetaMask or Rabby. The site learns only your public
          wallet address and the network your wallet is on. Every transaction is created by the site, shown in your
          wallet, and signed and sent by your wallet. The wallet is separate software with its own privacy policy, and it
          sends signed transactions through its own network provider.
        </p>
      </section>

      <section>
        <h2>2. Public blockchain data</h2>
        <p>
          Transactions on Elysium are public and permanent. That includes your address, balances, trades, claims, and the
          terms of any launch you create (name, symbol, description, links, image reference, fees and supply). Neither
          MOPSY nor anyone else can change or delete them.
        </p>
      </section>

      <section>
        <h2>3. Reading the blockchain (RPC providers)</h2>
        <p>
          Your browser reads Elysium directly through RPC providers: a dedicated endpoint (currently Alchemy) and, if
          it is unavailable, the public Elysium endpoints (Kinetiq and Conduit). Like any web server, these providers
          receive your IP address and the requests your browser makes. When you are connected, those requests include
          your wallet address, for example to show your balances. Each provider handles this data under its own policy.
        </p>
      </section>

      <section>
        <h2>4. Token images and IPFS</h2>
        <ul>
          <li>
            When a creator uploads a token image, it goes to this site&rsquo;s server. The server checks the file and
            publishes it to IPFS through Pinata. Uploaded images are public. Copies on IPFS can stay available
            indefinitely, even if MOPSY stops serving them.
          </li>
          <li>
            To prevent abuse, the server counts uploads per IP address for one hour. It keeps this count in memory only
            and does not store it.
          </li>
          <li>Token images are loaded in your browser from the ipfs.io gateway, which receives your IP address.</li>
        </ul>
      </section>

      <section>
        <h2>5. Hosting</h2>
        <p>
          The site and its server functions are hosted on Vercel. Vercel processes standard request data, such as IP
          address, browser type and the page requested, to deliver and protect the site under its own policy. MOPSY adds
          no analytics on top.
        </p>
      </section>

      <section>
        <h2>6. Prices</h2>
        <p>
          The HYPE/USD price shown in the launch wizard is fetched by the server from Hyperliquid and CoinGecko. No
          information about you is sent with those requests.
        </p>
      </section>

      <section>
        <h2>7. Stored on your device</h2>
        <p>The site keeps a few things in your browser so it works across reloads. None of it is sent to MOPSY:</p>
        <ul>
          <li>Which wallet you connected and its address, so the connection restores when you come back.</li>
          <li>Hashes of transactions you sent, so a reload can still show their result. They are kept for up to a day.</li>
          <li>An unfinished launch draft, kept in that browser tab until the launch confirms or the tab closes.</li>
        </ul>
        <p>Clearing this site&rsquo;s data in your browser removes all of it.</p>
      </section>

      <section>
        <h2>8. Automated payouts</h2>
        <p>
          An automated service may pay holder rewards on chain. It works only from public blockchain data and does not
          need or collect anything else about you.
        </p>
      </section>

      <section>
        <h2>9. Changes</h2>
        <p>If the site&rsquo;s data handling changes, this page will be updated and the date above will change.</p>
      </section>
    </LegalPage>
  );
}
