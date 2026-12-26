// Tunables for smooth streaming (INF-1): how new text is revealed and faded in.
// Tokens arrive in clumps (SSE chunks, network); the reveal turns them into an even flow of letters.
// See lib/smooth.ts for how these are used.

export const SMOOTH = {
  /**
   * Natural frequency ω (1/s) of the critically damped spring that moves the visible length toward
   * the received length. A steady stream is followed 2/ω seconds behind (≈ 140 ms at 14), and clumps
   * shorter than about that are spread out evenly. Lower = smoother but further behind.
   */
  omega: 14,
  /**
   * Lag, in seconds of text at the current incoming rate, beyond which the spring speeds up: ω is
   * multiplied by lag / softLag. So after a big clump (a stall that resumes, a reconnect) the reveal
   * catches up within a few frames instead of trailing the model.
   */
  softLagS: 0.3,
  /** Floor for that lag in characters, so a slow or just-starting stream doesn't count as "behind". */
  minSoftLagChars: 48,
  /** Never more than this many characters behind: beyond it, jump to the soft lag at once. */
  hardLagChars: 800,
  /** ω once the reply has ended: the rest appears quickly (time constant 1/ω ≈ 36 ms), no crawl, no snap. */
  finishOmega: 28,
  /** Time constant (s) of the moving average of the incoming rate (characters per second). */
  rateTauS: 0.5,
  /** Frames longer than this (a background tab, a long task) are treated as this long (s). */
  maxDtS: 0.1,
  /** How long a new letter takes to fade from transparent to opaque (ms), with FADE_EASING. */
  fadeMs: 320,
  /** A letter keeps its own element this much longer (ms), so it becomes plain text only after its fade. */
  fadeKeepMs: 80,
  /**
   * Letters that appeared within the same slot of this many ms share one element and one animation.
   * Their start times differ by less than a frame, so it looks the same as one per letter, but the
   * number of fading elements stays near (fadeMs + fadeKeepMs) / fadeGroupMs however fast text
   * arrives (≈ 16 instead of 100–200 on a fast stream), which keeps style and React work small on
   * slow phones.
   */
  fadeGroupMs: 25,
} as const;

export type SmoothConfig = { -readonly [K in keyof typeof SMOOTH]: number };

/**
 * For text that comes only once a second, like the steps of a helper: with the pace above it would stand still for half of the
 * time and rush for the rest. This one stays between 80 and 113 % of the real speed, about 1.4 s behind.
 */
export const ONCE_A_SECOND: SmoothConfig = { ...SMOOTH, omega: 2, softLagS: 2.5, rateTauS: 2, hardLagChars: 2000, finishOmega: 8 };

/** The fade's easing: ease-out quad (quick at first, settles gently). */
export const FADE_EASING = "cubic-bezier(0.5, 1, 0.89, 1)";
