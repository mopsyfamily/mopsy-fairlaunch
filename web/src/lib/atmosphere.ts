/**
 * Shared, mutable scene state read every frame by the WebGL layers. GSAP tweens these fields directly,
 * so palette changes are continuous across sections and routes instead of restarting.
 */
export const atmosphere = {
  /** 0 copper · 1 silver · 2 blue · 3 copper again (wraps) */
  palette: 0,
  /** overall ribbon brightness; landing ~1, app pages lower so data stays primary */
  intensity: 1,
  /** vertical drift, advanced by scroll so the ribbons flow with the page */
  drift: 0,
};

/** Where the Mopsy Core sits, in viewport units (-1..1), and how open its ring is. */
export const core = {
  x: 0.42,
  y: 0.02,
  scale: 1,
  ring: 0, // 0 open orbit · 1 closed around the core (the lock)
  opacity: 0,
};

export const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
