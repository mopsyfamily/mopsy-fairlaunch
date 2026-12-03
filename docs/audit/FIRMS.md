# Audit firm shortlist (researched 2026-12-03)

This shortlist comes from the firms' own pages and public reports. No project details were sent to any service.
Prices are **quote only** unless a source is given. "Unverified" means it was seen only in a search snippet or a
secondary source.

## Recommendation for MOPSY

The code is already deployed and immutable, so choose a **private audit**:
- **Avoid a public contest.** Code4rena and most contests publish the code when they start, which would expose any
  bug in live contracts that can't be patched.
- **Ask for v4-hook experience.** Prefer firms with **public Uniswap v4 hook reports**.
- **Ask for an assessment with mitigations.** Ask each firm to scope the work as an assessment whose recommendations
  fit the levers MOPSY actually has: disallowing WHYPE for new launches, staying in pre-launch, or deploying a new
  factory. A fix review applies only if a new factory is deployed.

Suggested first requests:
1. **OpenZeppelin:** audited v4 core and its own uniswap-hooks library.
2. **Cyfrin:** several public v4 hook reports.
3. **Spearbit / Cantina:** reviewed the Angstrom v4 hook.

If budget or speed matters more:
4. **Pashov Audit Group:** fast quotes, fixed price.
5. **Guardian:** has a v4 hooks report.

## Shortlist

| Firm | Model | Public Uniswap v4 hook evidence | Request a quote | Pricing / lead time (stated) |
|---|---|---|---|---|
| **OpenZeppelin** | Private audit (2+ researchers, project manager), fix review included ([page](https://www.openzeppelin.com/security-audits)) | Strongest: v4 core and the uniswap-hooks library ([v1.1.0-rc.2](https://www.openzeppelin.com/news/openzeppelin-uniswap-hooks-v1.1.0-rc-2-audit), [Milestone 1](https://www.openzeppelin.com/news/uniswap-hooks-library-milestone-1-audit)); listed for Uniswap's DualPool hook ([Uniswap docs](https://developers.uniswap.org/docs/protocols/v4-hooks/dualpool/security)) | [openzeppelin.com/request](https://www.openzeppelin.com/request?id=request_audit-security_audits_hero) | quote only |
| **Cyfrin** | Private audit; also CodeHawks contests | Several: Steer phantom-liquidity hook (Nov 2026), Bunni v2, Sorella L2 Angstrom ([reports repo](https://github.com/Cyfrin/cyfrin-audit-reports)); [hooks deep-dive](https://www.cyfrin.io/blog/uniswap-v4-hooks-security-deep-dive) | cyfrin.io (request URL unverified; pricing page blocked) | quote only |
| **Spearbit / Cantina** | Researcher-team review; competitions and bounties too | Sorella Angstrom v4 hook, Oct 2024 ([report](https://cantina.xyz/portfolio/c2fe4e46-66a3-416e-ab26-40dd4b437ff6)) | [cantina.security/contact](https://www.cantina.security/contact) | quote only |
| **Trail of Bits** | Private assessment | Audited v4 core ([PDF](https://unpkg.com/@uniswap/v4-core@1.0.2/docs/security/audits/TrailOfBits_audit_core.pdf)); hook-security blog post unverified | [trailofbits.com/contact](https://www.trailofbits.com/contact/) | quote only |
| **ChainSecurity** | Private audit | Arrakis v4 module, an integration rather than a hook ([PDF](https://reports.chainsecurity.com/ArrakisFinance/ChainSecurity_ArrakisFinance_UniswapV4Module_Audit.pdf)) | [chainsecurity.com/request-audit](https://www.chainsecurity.com/request-audit/) | quote only |
| **Guardian** | Private audit, two competing teams ([site](https://guardian.security/)) | M0 v4 hooks report (mirrored [PDF](https://r0bert-ethack.github.io/pdfs/Guardian_M0_Uniswap_V4_Hooks_report.pdf)) | [guardian.security/work-with-us](https://guardian.security/work-with-us/) | quote only |
| **Pashov Audit Group** | Senior researcher group; same team throughout; fix review included | none confirmed | [pashov.com/request-audit](https://www.pashov.com/request-audit) | fixed price by size and complexity; quote "usually within a few hours"; 2–4 weeks for complex protocols, often starting at once ([site](https://www.pashov.com/)) |
| **Zellic** | Private audit | none found | [zellic.io/contact](https://www.zellic.io/contact) | quote only |
| **Hacken** | Private audit | a fee-hook audit listing, Jan 2026 (unverified, page blocked) | hacken.io | quote only |
| **Code4rena** | Competitive contest; private or KYC contests on request | not checked | [go.code4rena.com/start](https://go.code4rena.com/start) | pool sized to the scope; accepts live code under [live-code rules](https://docs.code4rena.com/competitions/live-code-rules.md) (findings sensitive until publication) |
| **Sherlock** | Collaborative audit, or its "Audit Engine" (AI plus humans; a bug bash on live code) | not checked | [sherlock.xyz/contact](https://sherlock.xyz/contact) | priced from `solidity-metrics` on the frozen commit ([requirements](https://docs.sherlock.xyz/collaborative-audits/scoping-and-audit-requirements.md)) |

Not checked: Consensys Diligence, Halborn, Three Sigma, Macro.

## Indicative market range (not a quote)

- **Size and duration:** a vendor comparison page (not independent) puts 500–3,000 LOC "standard DeFi" audits at
  **$20K–$100K over 2–4 weeks**, with a 25–50% premium for a rush
  ([source](https://www.spark.money/tools/crypto-smart-contract-audit-cost-comparison)).
- **Weekly rates:** the same page quotes about $25K per engineer-week for Trail of Bits, and about $32K–48K per
  researcher-week for Spearbit.
- **No firm publishes prices.** Treat these figures as rough.

## What firms typically require

These are all covered by [REQUEST.md](REQUEST.md):
- a frozen commit and an in-scope file list;
- all tests passing, with run instructions;
- documentation of actors and their permissions;
- prior reports or internal reviews;
- developers available during the audit, and a fix review scheduled afterwards.

Contests also want the repo ready about 2 business days ahead, and a deposit or a funded pool 48 hours before the
start.
