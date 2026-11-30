# MOPSY design system

Reference: the provided screen recording (cinematic liquid-light ribbons over deep black, bronze to silver to blue).
Nothing from it is copied: no horse, no branding, no compositions. What carries over is the atmosphere.

## Read
- **Product:** a token launchpad where every term is fixed on chain. The audience is crypto-native, but the tone is closer to a foundry than a casino: heavy material, permanence, molten metal.
- **One idea:** liquidity cast in metal. The Mopsy Core (a molten sculpture held by a single ring) is the brand object. It stands for the permanently locked position.

## Color
| Token | Value | Use |
|---|---|---|
| `--void` | `#050506` | page ground |
| `--text` | `#EFE9E1` | primary text; the CTA pill (16.9:1 against void text) |
| `--text-2` | `#A9A39B` | secondary text (8.15:1) |
| `--text-3` | `#8A847C` | metadata only (5.5:1 on void, 4.63:1 on the lightest glass) |
| `--copper` | `#D08A5A` | the accent: active state, key figures, focus ring (7.24:1) |
| `--silver` | `#BCC3CD` | cool secondary light |
| `--blue` | `#6E93D8` | light only (atmosphere, Core reflections), never UI chrome |
| `--up` / `--down` | `#9CC8A4` / `#E59A87` | market direction, always beside words |

The primary CTA is a solid warm-white pill (`--text` background, void text), as in the reference. Copper is not a button color; it marks the one place that matters.

## Type
- **Display:** Cormorant Garamond Light (300), oversized: hero up to 168px, `-0.02em`. Its thin, high-contrast cut matches the reference's chiselled, cast feel.
- **UI:** Manrope (400/500/600), clean and open at 13–16px.
- **Figures:** IBM Plex Mono with tabular numerals and slashed zero.
- **Labels:** 11px Manrope 600, `0.18em` tracking, uppercase. Small and quiet, like the reference nav.

## Glass
Used only on floating surfaces: nav, menus, dropdowns, cards, trading and wallet panels, dialogs.
- Fill `rgba(14,12,11,0.58)` with `blur(16px) saturate(140%)`, so text keeps ≥ 4.5:1 over the brightest ribbon.
- Border: 1px `rgba(255,255,255,0.09)`.
- Reflection: a 1px top inner highlight, plus a faint top-to-transparent sheen on the top 40% only. No glow and no colored borders.
- Radii: 20px panels, 12px fields, 999px only for pills (nav bar, CTA, segmented controls).

## Motion (dial 8)
- **Atmosphere:** one fixed WebGL shader for the whole app. Scroll drives its palette (copper, silver, blue, copper) and drift, so it never restarts between sections. On app pages it runs at lower intensity, so the data stays primary.
- **Landing:** each section has one distinct move.
  - Hero: blur-to-sharp word reveal; the Core rises.
  - Manifesto: words light up with scroll, from a readable 32% floor, fully lit by the time the passage is centred.
  - Modes: two cards side by side, each cast upward inside its own outline (clip-path reveal), then its words settle. No pinning.
  - Lock: the headline resolves from blur; each divider draws full width, then its term settles. The ring closes around the Core in the empty space under the copy.
  - Discovery: cards rise in a stagger.
  - CTA: magnetic buttons; the palette returns to copper.
- **Layout rule:** animation may never move content outside its own section. Reveals use opacity, blur, clip-path and small y-offsets, play once (reverse scrolling never hides content again), and never tie a text's opacity or position to scroll. Triggers are re-measured when fonts load or the page height changes.
- **Limits:** no pinned sections. Durations of 400–900ms with `expo.out` / `power3.out`; exits are faster than entrances.
- **Reduced motion:** final states, a still atmosphere frame, and a static Core.

## Rules
No emoji, no gradient text, no glowing borders, no stat cards with invented numbers, no fake feeds, no purple.
